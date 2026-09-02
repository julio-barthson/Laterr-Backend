import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';

import { AppRole } from '../generated/prisma/enums';
import { mutateOwned } from '../common/ownership';
import { PlanAccessService } from '../plans/plan-access.service';
import { PrismaService } from '../prisma/prisma.service';
import { RoleRequestMailService } from './role-request-mail.service';
import type { CreateRoleRequestDto } from './dto/role-request.dto';

@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: PlanAccessService,
    private readonly requestMail: RoleRequestMailService,
  ) {}

  /** Whether the caller's plan unlocks role requests. */
  access(actorId: string) {
    return this.plans.check(actorId, 'roles');
  }

  listMyRoles(actorId: string) {
    return this.prisma.userRole.findMany({
      where: { userId: actorId },
      orderBy: { createdAt: 'asc' },
      select: { role: true, createdAt: true },
    });
  }

  listMyRequests(actorId: string) {
    return this.prisma.roleRequest.findMany({
      where: { userId: actorId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        requestedRole: true,
        reason: true,
        status: true,
        decisionNote: true,
        decidedAt: true,
        createdAt: true,
      },
    });
  }

  async create(actorId: string, dto: CreateRoleRequestDto) {
    await this.plans.assertRoles(actorId);

    const held = await this.prisma.userRole.findUnique({
      where: { userId_role: { userId: actorId, role: dto.requestedRole } },
      select: { role: true },
    });

    if (held) {
      throw new ConflictException('You already have this role.');
    }

    const pending = await this.prisma.roleRequest.findFirst({
      where: {
        userId: actorId,
        requestedRole: dto.requestedRole,
        status: 'pending',
      },
      select: { id: true },
    });

    if (pending) {
      throw new ConflictException(
        'A pending request for this role already exists.',
      );
    }

    const created = await this.prisma.roleRequest.create({
      data: {
        userId: actorId,
        requestedRole: dto.requestedRole,
        reason: dto.reason ?? null,
      },
      select: {
        id: true,
        requestedRole: true,
        reason: true,
        status: true,
        createdAt: true,
      },
    });

    await this.requestMail.sendSubmitted(created.id);

    return created;
  }

  /**
   * Reimplements `tg_role_requests_user_update_guard`.
   *
   * That trigger let a non-admin change **only** the `status` column, and only
   * from `pending` to `cancelled`. Here that rule is structural rather than
   * checked: cancelling is the only self-service write, this is the only method
   * that performs it, and the `where` pins both the owner and the source status.
   * A requester therefore has no way to reach `decided_by`, `decided_at`,
   * `decision_note` or `requested_role` at all.
   */
  async cancel(actorId: string, id: string) {
    await mutateOwned(
      () =>
        this.prisma.roleRequest.updateMany({
          where: { id, userId: actorId, status: 'pending' },
          data: { status: 'cancelled' },
        }),
      'Pending role request',
    );
  }

  /**
   * Grants a platform role idempotently. Used by the admin console and by
   * approval; `owner` is refused because platform ownership comes from
   * PLATFORM_OWNER_EMAIL at registration, not from a grant.
   */
  async grant(userId: string, role: AppRole): Promise<void> {
    if (role === AppRole.owner) {
      throw new BadRequestException(
        'The platform owner role cannot be granted through the console.',
      );
    }

    await this.prisma.userRole.upsert({
      where: { userId_role: { userId, role } },
      create: { userId, role },
      update: {},
    });
  }
}
