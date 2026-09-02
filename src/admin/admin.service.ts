import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';

import { seatsFor } from '../billing/plans';
import { AppRole } from '../generated/prisma/enums';
import { mutateOwned, requireFound } from '../common/ownership';
import { PrismaService } from '../prisma/prisma.service';
import { RoleRequestMailService } from '../roles/role-request-mail.service';
import { RolesService } from '../roles/roles.service';
import { AuditService } from './audit.service';
import { PlatformRoleService } from './platform-role.service';
import type { SetUserRoleDto, UpdateSubscriptionDto } from './dto/admin.dto';

const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly platformRoles: PlatformRoleService,
    private readonly roles: RolesService,
    private readonly audit: AuditService,
    private readonly requestMail: RoleRequestMailService,
  ) {}

  async access(actorId: string) {
    return { isAdmin: await this.platformRoles.has(actorId, AppRole.admin) };
  }

  async stats(actorId: string) {
    await this.platformRoles.assertAdmin(actorId);

    const since = new Date(Date.now() - 7 * DAY_MS);

    const [
      users,
      schedules,
      followups,
      bookings,
      bookingRequests,
      pendingRoleRequests,
      workspaces,
      newUsers7d,
      newSchedules7d,
    ] = await Promise.all([
      // `user`, not `profile`. They are one-to-one today, but a user whose
      // profile row is missing is exactly the account an operator most needs
      // to see, and counting profiles would hide it.
      this.prisma.user.count(),
      this.prisma.schedule.count(),
      this.prisma.followup.count(),
      // Bookings, not booking *requests*. These were transposed: the card read
      // "Bookings" and showed the count of `booking_requests`, which is the
      // "request a time" inbox — a different model that is usually empty. The
      // dashboard reported zero bookings on an instance that had them.
      this.prisma.booking.count(),
      this.prisma.bookingRequest.count(),
      this.prisma.roleRequest.count({ where: { status: 'pending' } }),
      this.prisma.workspace.count(),
      this.prisma.user.count({ where: { createdAt: { gte: since } } }),
      this.prisma.schedule.count({ where: { createdAt: { gte: since } } }),
    ]);

    return {
      users,
      schedules,
      followups,
      bookings,
      bookingRequests,
      pendingRoleRequests,
      workspaces,
      newUsers7d,
      newSchedules7d,
    };
  }

  /**
   * The user directory. Three queries joined in memory, as the original did —
   * the alternative is a nested include that pulls every role and subscription
   * row per profile.
   */
  async listUsers(actorId: string) {
    await this.platformRoles.assertAdmin(actorId);

    const profiles = await this.prisma.profile.findMany({
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: {
        id: true,
        displayName: true,
        username: true,
        avatarUrl: true,
        persona: true,
        createdAt: true,
        user: { select: { email: true } },
      },
    });

    if (profiles.length === 0) {
      return [];
    }

    const ids = profiles.map((profile) => profile.id);

    const [roles, subscriptions] = await Promise.all([
      this.prisma.userRole.findMany({
        where: { userId: { in: ids } },
        select: { userId: true, role: true },
      }),
      this.prisma.subscription.findMany({
        where: { userId: { in: ids } },
        select: { userId: true, plan: true, status: true, seats: true },
      }),
    ]);

    const roleMap = new Map<string, AppRole[]>();
    for (const { userId, role } of roles) {
      const list = roleMap.get(userId) ?? [];
      list.push(role);
      roleMap.set(userId, list);
    }

    const subMap = new Map(subscriptions.map((sub) => [sub.userId, sub]));

    return profiles.map(({ user, ...profile }) => ({
      ...profile,
      email: user.email,
      roles: roleMap.get(profile.id) ?? [],
      subscription: subMap.get(profile.id) ?? null,
    }));
  }

  /**
   * Grants or revokes a platform role.
   *
   * The self-demotion guard from the original is kept and widened: it refused
   * only `admin`, but an admin revoking their own `owner` row would lock
   * themselves out of the owner console just as effectively.
   */
  async setUserRole(actorId: string, userId: string, dto: SetUserRoleDto) {
    await this.platformRoles.assertAdmin(actorId);

    requireFound(
      await this.prisma.user.findUnique({
        where: { id: userId },
        select: { id: true },
      }),
      'User',
    );

    if (dto.action === 'grant') {
      await this.roles.grant(userId, dto.role);
    } else {
      if (userId === actorId && dto.role === AppRole.admin) {
        throw new BadRequestException('You cannot revoke your own admin role.');
      }

      await this.prisma.userRole.deleteMany({
        where: { userId, role: dto.role },
      });
    }

    await this.audit.record(actorId, `role.${dto.action}`, userId, {
      role: dto.role,
    });

    return { ok: true };
  }

  async listRoleRequests(actorId: string) {
    await this.platformRoles.assertAdmin(actorId);

    const requests = await this.prisma.roleRequest.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true,
        userId: true,
        requestedRole: true,
        reason: true,
        status: true,
        decisionNote: true,
        decidedAt: true,
        createdAt: true,
        user: {
          select: {
            email: true,
            profile: { select: { displayName: true, username: true } },
          },
        },
      },
    });

    return requests.map(({ user, ...request }) => ({
      ...request,
      email: user.email,
      displayName: user.profile?.displayName ?? null,
      username: user.profile?.username ?? null,
    }));
  }

  /**
   * Approves or denies a request, granting the role on approval.
   *
   * One transaction, and the decision write is pinned to `status: 'pending'`:
   * two admins clicking approve at once would otherwise both pass the read
   * check and file two decisions against the same row.
   */
  async decideRoleRequest(
    actorId: string,
    id: string,
    decision: 'approved' | 'denied',
    note: string | null,
  ) {
    await this.platformRoles.assertAdmin(actorId);

    const request = requireFound(
      await this.prisma.roleRequest.findUnique({
        where: { id },
        select: { id: true, userId: true, requestedRole: true, status: true },
      }),
      'Role request',
    );

    if (request.status !== 'pending') {
      throw new ConflictException('Request already resolved.');
    }

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.roleRequest.updateMany({
        where: { id, status: 'pending' },
        data: {
          status: decision,
          decidedById: actorId,
          decidedAt: new Date(),
          decisionNote: note,
        },
      });

      if (count === 0) {
        throw new ConflictException('Request already resolved.');
      }

      if (decision === 'approved') {
        await tx.userRole.upsert({
          where: {
            userId_role: {
              userId: request.userId,
              role: request.requestedRole,
            },
          },
          create: { userId: request.userId, role: request.requestedRole },
          update: {},
        });
      }
    });

    await this.audit.record(
      actorId,
      `role_request.${decision}`,
      request.userId,
      {
        requestId: id,
        role: request.requestedRole,
      },
    );

    await this.requestMail.sendDecided(
      request.userId,
      request.requestedRole,
      decision === 'approved',
      note,
    );

    return { ok: true };
  }

  async listSchedules(actorId: string) {
    await this.platformRoles.assertAdmin(actorId);

    return this.prisma.schedule.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true,
        title: true,
        category: true,
        status: true,
        startsAt: true,
        userId: true,
        createdAt: true,
      },
    });
  }

  async deleteSchedule(actorId: string, id: string) {
    await this.platformRoles.assertAdmin(actorId);

    await mutateOwned(
      () => this.prisma.schedule.deleteMany({ where: { id } }),
      'Schedule',
    );

    await this.audit.record(actorId, 'schedule.delete', null, {
      scheduleId: id,
    });
  }

  /**
   * The audit trail. Admin-readable, unlike the owner console's copy.
   *
   * No separate permission from the rest of this console: an admin who can
   * grant roles and delete schedules can already see the consequences of every
   * action recorded here, and hiding the record from the people taking the
   * actions is what created the accountability gap in the first place.
   */
  async auditLog(actorId: string, limit: number) {
    await this.platformRoles.assertAdmin(actorId);

    return this.audit.list(limit);
  }

  async listBookingRequests(actorId: string) {
    await this.platformRoles.assertAdmin(actorId);

    return this.prisma.bookingRequest.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  /**
   * Sets a plan by hand. The original called `.update()`, which silently
   * succeeds against zero rows — a user with no subscription row would have
   * looked updated and stayed on trial. This 404s instead.
   *
   * `seats` is recomputed from the plan rather than left as it was. Entitlement
   * checks all call `seatsFor(plan)` so the stored column does not gate
   * anything, but it is what this console displays back — granting Business by
   * hand and still reading "1 seat" makes an operator think the grant failed.
   */
  async updateSubscription(
    actorId: string,
    userId: string,
    dto: UpdateSubscriptionDto,
  ) {
    await this.platformRoles.assertAdmin(actorId);

    await mutateOwned(
      () =>
        this.prisma.subscription.updateMany({
          where: { userId },
          data: {
            plan: dto.plan,
            status: dto.status,
            seats: seatsFor(dto.plan),
          },
        }),
      'Subscription',
    );

    await this.audit.record(actorId, 'subscription.update', userId, {
      plan: dto.plan,
      status: dto.status,
    });

    return { ok: true };
  }
}
