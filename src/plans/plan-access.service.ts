import { ForbiddenException, Injectable } from '@nestjs/common';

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
}
