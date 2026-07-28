import { ForbiddenException, Injectable } from '@nestjs/common';

import { PlanTier } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Schedules a plan may hold at once. `null` means unlimited.
 *
 * Ported verbatim from the Lovable build: the only gated tier is `trial`, at 1
 * schedule. Every paid tier was unlimited — the per-plan feature differences
 * lived in the UI, not in this check.
 */
const SCHEDULE_LIMITS: Record<PlanTier, number | null> = {
  trial: 1,
  individual: null,
  family: null,
  business: null,
  enterprise: null,
};

export interface ScheduleQuota {
  plan: PlanTier;
  isTrial: boolean;
  used: number;
  limit: number | null;
  remaining: number | null;
}

@Injectable()
export class SubscriptionsService {
  constructor(private readonly prisma: PrismaService) {}

  async findOwn(actorId: string) {
    return this.prisma.subscription.findUnique({
      where: { userId: actorId },
    });
  }

  /**
   * Current schedule usage against the plan's allowance.
   *
   * The count deliberately includes cancelled and completed schedules, matching
   * the original — it counted every row for the user with no status filter. A
   * trial user who cancels their one schedule therefore still cannot create
   * another. That reads like an oversight rather than a decision, but it is the
   * shipped behaviour, and changing it is a product call rather than a port
   * correctness fix. See docs/authorization-matrix.md § Decisions.
   */
  async scheduleQuota(actorId: string): Promise<ScheduleQuota> {
    const [subscription, used] = await Promise.all([
      this.prisma.subscription.findUnique({
        where: { userId: actorId },
        select: { plan: true },
      }),
      this.prisma.schedule.count({ where: { userId: actorId } }),
    ]);

    // A missing subscription row is treated as trial, as the original did.
    const plan = subscription?.plan ?? PlanTier.trial;
    const limit = SCHEDULE_LIMITS[plan];

    return {
      plan,
      isTrial: plan === PlanTier.trial,
      used,
      limit,
      remaining: limit === null ? null : Math.max(0, limit - used),
    };
  }

  /** Throws 403 when the caller has no schedule allowance left. */
  async assertCanCreateSchedule(actorId: string): Promise<void> {
    const quota = await this.scheduleQuota(actorId);

    if (quota.limit !== null && quota.used >= quota.limit) {
      throw new ForbiddenException({
        message: 'Your trial includes one schedule. Upgrade to create more.',
        error: 'FREEMIUM_LIMIT',
        quota,
      });
    }
  }
}
