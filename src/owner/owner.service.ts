import { BadRequestException, Injectable } from '@nestjs/common';

import { AppRole, PlanTier, SubStatus } from '../generated/prisma/enums';
import { mutateOwned, requireFound } from '../common/ownership';
import { AuditService } from '../admin/audit.service';
import { PlatformRoleService } from '../admin/platform-role.service';
import { TokenService } from '../auth/token.service';
import { BookingMailService } from '../booking/booking-mail.service';
import { AccountMailService } from '../mail/account-mail.service';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CreateAnnouncementDto,
  UpdatePlatformSettingsDto,
  UpsertFeatureFlagDto,
} from './dto/owner.dto';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Monthly price per plan, used only for the MRR estimate on the overview.
 *
 * Ported verbatim from the original, including the fact that these numbers do
 * not match the pricing page ($8.99 / $14.99 / $29.99 / $799). The dashboard was
 * evidently written against an earlier price list and never resynced. Left as
 * found so the figure matches what the original reported; the marketing prices
 * live in the frontend's `marketing-content.ts` and remain the customer-facing
 * source of truth.
 */
const PLAN_PRICING: Record<PlanTier, number> = {
  [PlanTier.trial]: 0,
  [PlanTier.individual]: 9,
  [PlanTier.family]: 19,
  [PlanTier.business]: 29,
  [PlanTier.enterprise]: 99,
};

@Injectable()
export class OwnerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly platformRoles: PlatformRoleService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly accountMail: AccountMailService,
    private readonly bookingMail: BookingMailService,
  ) {}

  async access(actorId: string) {
    return { isOwner: await this.platformRoles.has(actorId, AppRole.owner) };
  }

  async overview(actorId: string) {
    await this.platformRoles.assertOwner(actorId);

    const now = Date.now();
    const since = (days: number) => new Date(now - days * DAY_MS);

    const [
      users,
      schedules,
      bookings,
      workspaces,
      new24h,
      new7d,
      new30d,
      schedules7d,
      subscriptions,
      recentProfiles,
    ] = await Promise.all([
      this.prisma.profile.count(),
      this.prisma.schedule.count(),
      this.prisma.booking.count(),
      this.prisma.workspace.count(),
      this.prisma.profile.count({ where: { createdAt: { gte: since(1) } } }),
      this.prisma.profile.count({ where: { createdAt: { gte: since(7) } } }),
      this.prisma.profile.count({ where: { createdAt: { gte: since(30) } } }),
      this.prisma.schedule.count({ where: { createdAt: { gte: since(7) } } }),
      this.prisma.subscription.findMany({
        select: { plan: true, status: true },
      }),
      this.prisma.profile.findMany({
        where: { createdAt: { gte: since(30) } },
        select: { createdAt: true },
      }),
    ]);

    const planCounts: Partial<Record<PlanTier, number>> = {};
    const statusCounts: Partial<Record<SubStatus, number>> = {};
    let mrrUsd = 0;

    for (const { plan, status } of subscriptions) {
      planCounts[plan] = (planCounts[plan] ?? 0) + 1;
      statusCounts[status] = (statusCounts[status] ?? 0) + 1;

      // Only `active` counts toward revenue — a trialing business plan has
      // access (see PlanAccessService) but is not yet paying.
      if (status === SubStatus.active) {
        mrrUsd += PLAN_PRICING[plan];
      }
    }

    const signupsByDay: Record<string, number> = {};
    for (const { createdAt } of recentProfiles) {
      const day = createdAt.toISOString().slice(0, 10);
      signupsByDay[day] = (signupsByDay[day] ?? 0) + 1;
    }

    return {
      totals: { users, schedules, bookings, workspaces },
      growth: { new24h, new7d, new30d, schedules7d },
      revenue: {
        mrrUsd,
        arrUsd: mrrUsd * 12,
        planCounts,
        statusCounts,
        paying: statusCounts[SubStatus.active] ?? 0,
      },
      signupsByDay,
    };
  }

  // -------- Platform settings --------

  async updateSettings(actorId: string, dto: UpdatePlatformSettingsDto) {
    await this.platformRoles.assertOwner(actorId);

    const updated = await this.prisma.platformSettings.update({
      where: { id: 1 },
      data: { ...dto, updatedById: actorId },
    });

    await this.audit.record(actorId, 'platform_settings.update', null, {
      ...dto,
    });

    return updated;
  }

  // -------- Feature flags --------

  async listFlags(actorId: string) {
    await this.platformRoles.assertOwner(actorId);

    return this.prisma.featureFlag.findMany({ orderBy: { key: 'asc' } });
  }

  async upsertFlag(actorId: string, dto: UpsertFeatureFlagDto) {
    await this.platformRoles.assertOwner(actorId);

    const flag = await this.prisma.featureFlag.upsert({
      where: { key: dto.key },
      create: {
        key: dto.key,
        enabled: dto.enabled,
        description: dto.description ?? null,
        updatedById: actorId,
      },
      update: {
        enabled: dto.enabled,
        description: dto.description ?? null,
        updatedById: actorId,
      },
    });

    await this.audit.record(actorId, 'feature_flag.upsert', null, {
      key: dto.key,
      enabled: dto.enabled,
    });

    return flag;
  }

  async deleteFlag(actorId: string, key: string) {
    await this.platformRoles.assertOwner(actorId);

    await mutateOwned(
      () => this.prisma.featureFlag.deleteMany({ where: { key } }),
      'Feature flag',
    );

    await this.audit.record(actorId, 'feature_flag.delete', null, { key });
  }

  // -------- Announcements --------

  async listAnnouncements(actorId: string) {
    await this.platformRoles.assertOwner(actorId);

    return this.prisma.announcement.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async createAnnouncement(actorId: string, dto: CreateAnnouncementDto) {
    await this.platformRoles.assertOwner(actorId);

    const announcement = await this.prisma.announcement.create({
      data: {
        title: dto.title,
        body: dto.body,
        variant: dto.variant,
        active: dto.active,
        endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
        createdById: actorId,
      },
    });

    await this.audit.record(actorId, 'announcement.create', null, {
      title: dto.title,
    });

    return announcement;
  }

  async setAnnouncementActive(actorId: string, id: string, active: boolean) {
    await this.platformRoles.assertOwner(actorId);

    await mutateOwned(
      () =>
        this.prisma.announcement.updateMany({
          where: { id },
          data: { active },
        }),
      'Announcement',
    );

    await this.audit.record(actorId, 'announcement.toggle', null, {
      id,
      active,
    });
  }

  // -------- User operations --------

  /**
   * Replaces `supabaseAdmin.auth.admin.signOut(user, 'global')`.
   *
   * Owning auth makes this exact rather than approximate: every refresh token
   * for the user is revoked, so their session dies at the next refresh. The
   * outstanding access token stays valid for its remaining lifetime — up to 15
   * minutes — which is the same window Supabase's global sign-out left open.
   */
  async forceSignOut(actorId: string, userId: string) {
    await this.platformRoles.assertOwner(actorId);

    const target = requireFound(
      await this.prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true },
      }),
      'User',
    );

    await this.tokens.revokeAllForUser(userId);

    // Revoking refresh tokens alone does not end the session: the access token
    // is a stateless JWT and stays valid until its own `exp`, so without this
    // "force sign out" left the user working for up to JWT_ACCESS_TTL. The
    // cut-off is what JwtStrategy checks on the very next request.
    await this.prisma.user.update({
      where: { id: userId },
      data: { sessionsValidFrom: new Date() },
    });

    await this.audit.record(actorId, 'user.force_signout', userId);

    this.accountMail.sendSessionsEnded(target.email);

    return { ok: true };
  }

  /**
   * Deletes a user and everything hanging off them — the schema cascades from
   * `users`, so this is one statement rather than the manual teardown the
   * original avoided by delegating to Supabase's admin API.
   *
   * The audit row is written first: it references the actor, not the target, so
   * it survives the delete, and writing it afterwards would lose the record if
   * the delete succeeded and the log write did not.
   */
  async deleteUser(actorId: string, userId: string) {
    await this.platformRoles.assertOwner(actorId);

    if (userId === actorId) {
      throw new BadRequestException('You cannot delete your own account here.');
    }

    const target = requireFound(
      await this.prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true },
      }),
      'User',
    );

    await this.audit.record(actorId, 'user.delete', userId, {
      email: target.email,
    });

    // Everything cascades off the user row, so both notices have to be built
    // while it still exists: the invitees whose meetings are about to vanish,
    // and the account holder, whose address is about to.
    const upcoming = await this.prisma.booking.findMany({
      where: {
        hostId: userId,
        status: { not: 'cancelled' },
        startsAt: { gt: new Date() },
      },
      select: { id: true },
    });

    await this.bookingMail.sendCancelledBeforeRemoval(
      upcoming.map((booking) => booking.id),
      'The host is no longer taking bookings on Laterr.',
    );

    this.accountMail.sendAccountDeleted(target.email);

    await this.prisma.user.delete({ where: { id: userId } });

    return { ok: true };
  }

  /**
   * Lean user list for the owner console's user operations.
   *
   * The original read `listAllUsers` from the *admin* module here, which only
   * worked because the platform owner also held the admin row. That coupling is
   * invisible and would break the console for an owner-only account, so the
   * owner console has its own list.
   */
  async listUsers(actorId: string, search: string) {
    await this.platformRoles.assertOwner(actorId);

    const needle = search.trim();

    return this.prisma.user.findMany({
      where:
        needle.length > 0
          ? {
              OR: [
                { email: { contains: needle, mode: 'insensitive' } },
                {
                  profile: {
                    displayName: { contains: needle, mode: 'insensitive' },
                  },
                },
                {
                  profile: {
                    username: { contains: needle, mode: 'insensitive' },
                  },
                },
              ],
            }
          : undefined,
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true,
        email: true,
        createdAt: true,
        profile: { select: { displayName: true, username: true } },
        roles: { select: { role: true } },
      },
    });
  }

  // -------- Workspaces and audit --------

  async listWorkspaces(actorId: string) {
    await this.platformRoles.assertOwner(actorId);

    return this.prisma.workspace.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true,
        name: true,
        kind: true,
        ownerId: true,
        createdAt: true,
        _count: { select: { members: true } },
      },
    });
  }

  async auditLog(actorId: string, limit: number) {
    await this.platformRoles.assertOwner(actorId);

    return this.audit.list(Math.min(Math.max(limit, 1), 500));
  }
}
