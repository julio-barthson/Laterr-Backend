import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { seatsFor } from '../billing/plans';
import { PlanTier, SubStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Plans that unlock shared workspaces.
 *
 * Family belongs here. It is sold as "up to 4 seats" and `seatsFor` grants
 * them, but Teams was gated on Business alone — so a Family customer paid for
 * four seats, got the same locked page as someone who had never paid at all,
 * and the `family` workspace kind was unreachable. Seats a plan cannot spend
 * are not a feature.
 */
const TEAM_PLANS: PlanTier[] = [
  PlanTier.family,
  PlanTier.business,
  PlanTier.enterprise,
];

/**
 * Plans that unlock role requests.
 *
 * Business and above, deliberately not Family. A role request is an
 * approval workflow aimed at an organisation with an admin to approve it; a
 * four-person household has nobody to escalate to.
 */
const ROLE_PLANS: PlanTier[] = [PlanTier.business, PlanTier.enterprise];

/** The two plan-gated features, and what each costs. */
export type GatedFeature = 'teams' | 'roles';

const PLANS_FOR: Record<GatedFeature, PlanTier[]> = {
  teams: TEAM_PLANS,
  roles: ROLE_PLANS,
};

/**
 * The cheapest plan that unlocks a feature, for the paywall to name.
 *
 * Derived from the lists above rather than written out beside them, so the
 * wall cannot end up advertising a different plan from the one the check
 * enforces. Order matters: these are cheapest-first.
 */
const UPGRADE_ORDER: PlanTier[] = [
  PlanTier.individual,
  PlanTier.family,
  PlanTier.business,
  PlanTier.enterprise,
];

function cheapestPlanFor(feature: GatedFeature): PlanTier {
  const allowed = PLANS_FOR[feature];

  return (
    UPGRADE_ORDER.find((plan) => allowed.includes(plan)) ?? PlanTier.business
  );
}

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
  /** Cheapest plan that would unlock this feature, for the paywall to name. */
  requires: PlanTier;
}

/**
 * Plan gate for Teams and Role requests.
 *
 * Note the two axes are independent: the *plan* must be one that includes the
 * feature AND the *status* must be active or trialing. A `trial` plan never
 * qualifies however healthy its status, which is why a fresh account cannot
 * create a workspace.
 *
 * The two features no longer share one list — Teams starts at Family, Roles at
 * Business — so every entry point names which one it is asking about.
 */
@Injectable()
export class PlanAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async check(
    actorId: string,
    feature: GatedFeature = 'teams',
  ): Promise<PlanAccess> {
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
      (PLANS_FOR[feature].includes(plan) &&
        ACTIVE_STATUSES.includes(status as SubStatus));

    return {
      allowed,
      plan,
      status,
      bypass,
      requires: cheapestPlanFor(feature),
    };
  }

  async assertTeams(actorId: string): Promise<void> {
    const access = await this.check(actorId, 'teams');

    if (!access.allowed) {
      throw new ForbiddenException({
        message:
          'Teams are available on the Family plan and above. Upgrade to create or join a workspace.',
        error: 'PLAN_REQUIRED',
        access,
      });
    }
  }

  async assertRoles(actorId: string): Promise<void> {
    const access = await this.check(actorId, 'roles');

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
