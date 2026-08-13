import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { seatsFor } from '../billing/plans';
import { PlanTier, SubStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';

/** Plans that unlock Teams and Role requests. */
const BUSINESS_PLANS: PlanTier[] = [PlanTier.business, PlanTier.enterprise];

/**
 * Subscription states counted as paying. `trialing` is included, matching the
 * original — a business plan mid-trial has access.
 */
const ACTIVE_STATUSES: SubStatus[] = [SubStatus.active, SubStatus.trialing];

export interface PlanAccess {
  allowed: boolean;
  plan: PlanTier;
  status: SubStatus | 'inactive';
  /** True when access comes from a platform role rather than the plan. */
  bypass: boolean;
}

/**
 * Shared Business-plan gate for Teams and Role requests.
 *
 * Note the two axes are independent: the *plan* must be business or enterprise
 * AND the *status* must be active or trialing. A `trial` plan never qualifies
 * however healthy its status, which is why a fresh account cannot create a
 * workspace.
 */
@Injectable()
export class PlanAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async check(actorId: string): Promise<PlanAccess> {
    const [roles, subscription] = await Promise.all([
      this.prisma.userRole.findMany({
        where: { userId: actorId, role: { in: ['admin', 'owner'] } },
        select: { role: true },
      }),
      this.prisma.subscription.findUnique({
        where: { userId: actorId },
        select: { plan: true, status: true },
      }),
    ]);

    const bypass = roles.length > 0;
    const plan = subscription?.plan ?? PlanTier.trial;
    const status = subscription?.status ?? 'inactive';

    const allowed =
      bypass ||
      (BUSINESS_PLANS.includes(plan) &&
        ACTIVE_STATUSES.includes(status as SubStatus));

    return { allowed, plan, status, bypass };
  }

  async assertTeams(actorId: string): Promise<void> {
    const access = await this.check(actorId);

    if (!access.allowed) {
      throw new ForbiddenException({
        message:
          'Teams are available on the Business plan. Upgrade to create or join a workspace.',
        error: 'PLAN_REQUIRED',
        access,
      });
    }
  }

  async assertRoles(actorId: string): Promise<void> {
    const access = await this.check(actorId);

    if (!access.allowed) {
      throw new ForbiddenException({
        message:
          'Role requests are available on the Business plan. Upgrade to request additional access.',
        error: 'PLAN_REQUIRED',
        access,
      });
    }
  }

  /**
   * How many people a workspace may hold, and how many of those are spoken for.
   *
   * Seats belong to the workspace *owner's* subscription, not to whoever is
   * doing the inviting: the owner is who pays, and an admin on a trial can
   * legitimately invite into a workspace someone else bought.
   *
   * Pending invites count. Seats are only meaningful if they are reserved when
   * offered — otherwise a Family owner sends ten invites, all ten are accepted,
   * and the limit is discovered by nine people who have already joined.
   */
  async seatUsage(workspaceId: string): Promise<{
    limit: number;
    members: number;
    pendingInvites: number;
    used: number;
    remaining: number;
  }> {
    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { ownerId: true },
    });

    if (!workspace) throw new NotFoundException('Workspace not found');

    const [subscription, members, pendingInvites] = await Promise.all([
      this.prisma.subscription.findUnique({
        where: { userId: workspace.ownerId },
        select: { plan: true },
      }),
      this.prisma.workspaceMember.count({ where: { workspaceId } }),
      this.prisma.workspaceInvite.count({
        where: {
          workspaceId,
          status: 'pending',
          // An expired invite holds nothing: it can never be redeemed, and
          // counting it would strand a seat permanently.
          expiresAt: { gt: new Date() },
        },
      }),
    ]);

    const limit = seatsFor(subscription?.plan ?? PlanTier.trial);
    const used = members + pendingInvites;

    return {
      limit,
      members,
      pendingInvites,
      used,
      remaining: Math.max(0, limit - used),
    };
  }

  /**
   * Throws 403 when a workspace has no seat free.
   *
   * `countPending` is false when redeeming an invite: that invite is itself one
   * of the pending ones, so counting it would make the last seat unusable.
   */
  async assertSeatAvailable(
    workspaceId: string,
    { countPending = true }: { countPending?: boolean } = {},
  ): Promise<void> {
    const usage = await this.seatUsage(workspaceId);
    const used = countPending ? usage.used : usage.members;

    if (used < usage.limit) return;

    throw new ForbiddenException({
      message: `This workspace includes ${usage.limit} seat${
        usage.limit === 1 ? '' : 's'
      } and they are all taken. Upgrade the plan or remove a member to add someone.`,
      error: 'SEAT_LIMIT',
      usage,
    });
  }
}
