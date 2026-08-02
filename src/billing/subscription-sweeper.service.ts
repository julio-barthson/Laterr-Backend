import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';

import type { EnvironmentVariables } from '../config/env.validation';
import { PlanTier, SubStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { seatsFor } from './plans';

/**
 * Drops cancelled subscriptions to trial once the paid period is over.
 *
 * Without this, `cancelAtPeriodEnd` is a flag nothing reads: a customer cancels,
 * keeps their plan — correctly — and then keeps it forever. Cancelling has to
 * eventually take effect, and this is the only place that makes it happen.
 *
 * Hourly rather than every five minutes. A period end is a date, not a moment;
 * nobody notices an extra fifty minutes of access, and the query is a full scan
 * of a table that grows with paying customers.
 */
@Injectable()
export class SubscriptionSweeperService {
  private readonly logger = new Logger(SubscriptionSweeperService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  private get enabled(): boolean {
    return this.config.get('SUBSCRIPTION_SWEEP_ENABLED', { infer: true });
  }

  @Cron(CronExpression.EVERY_HOUR, { name: 'subscription-expiry' })
  async sweep(): Promise<void> {
    if (!this.enabled) return;

    try {
      const expired = await this.expireDue();

      if (expired > 0) {
        this.logger.log(`Expired ${expired} cancelled subscription(s)`);
      }
    } catch (error) {
      // A throw out of a cron handler is an unhandled rejection, and the next
      // sweep is an hour away.
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Subscription sweep failed: ${message}`);
    }
  }

  /**
   * Expire everything whose paid period has run out.
   *
   * A null `renewsAt` counts as due. It should not happen — every cancellation
   * path sets one — but if it ever does, the alternative is a cancelled
   * customer holding a paid tier permanently for free, which is worse than
   * ending a period whose end date we never knew.
   */
  async expireDue(now = new Date()): Promise<number> {
    const due = {
      cancelAtPeriodEnd: true,
      OR: [{ renewsAt: { lte: now } }, { renewsAt: null }],
    };

    // Read first, purely so the log names who was affected. The update below is
    // what actually decides — a row that slips in between the two is caught on
    // the next pass.
    const affected = await this.prisma.subscription.findMany({
      where: due,
      select: { userId: true, plan: true, renewsAt: true },
    });

    if (affected.length === 0) return 0;

    // Clearing `cancelAtPeriodEnd` in the same statement is the idempotency:
    // a swept row no longer matches, so a second run is a no-op and two
    // instances racing cannot double-apply.
    const { count } = await this.prisma.subscription.updateMany({
      where: due,
      data: {
        plan: PlanTier.trial,
        status: SubStatus.canceled,
        seats: seatsFor(PlanTier.trial),
        cancelAtPeriodEnd: false,
        // The subscription no longer exists at the processor. The *customer*
        // id is kept, so resubscribing reuses their payment profile rather
        // than creating a second customer record for the same person.
        providerSubscriptionId: null,
        renewsAt: null,
      },
    });

    for (const subscription of affected) {
      if (!subscription.renewsAt) {
        this.logger.warn(
          `Expired ${subscription.userId} from ${subscription.plan} with no renewsAt recorded`,
        );
        continue;
      }

      this.logger.log(
        `Expired ${subscription.userId} from ${subscription.plan} to trial`,
      );
    }

    return count;
  }
}
