import { ForbiddenException, Injectable } from '@nestjs/common';

import { PlanTier, ScheduleStatus } from '../generated/prisma/enums';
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
   * Cancelled schedules do not count. The original filtered on nothing at all,
   * which meant a trial user who cancelled their single schedule could never
   * create another one — permanently stuck behind an "Upgrade to create more"
   * message, with no way back even after removing what they had. That is a
   * dead end, not a limit, so it is fixed here rather than preserved.
   *
   * Completed schedules *do* still count: the PRD grants one free schedule
   * total, not one at a time, and someone who ran their trial meeting has had
   * the thing the trial offers.
   */
  async scheduleQuota(actorId: string): Promise<ScheduleQuota> {
    const [subscription, used] = await Promise.all([
      this.prisma.subscription.findUnique({
        where: { userId: actorId },
        select: { plan: true },
      }),
      this.prisma.schedule.count({
        where: { userId: actorId, status: { not: ScheduleStatus.cancelled } },
      }),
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
