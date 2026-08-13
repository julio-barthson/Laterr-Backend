import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';

import type { EnvironmentVariables } from '../config/env.validation';
import { PlanTier, SubStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { BillingMailService } from './billing-mail.service';
import { seatsFor } from './plans';

/**
 * How long a cancelled subscription with no recorded end date is honoured.
 *
 * A null `renewsAt` used to count as *due now*, which meant a customer whose
 * processor never told us their period end lost access on the next sweep —
 * within the hour of cancelling, having paid for the month. Long enough to
 * outlast any monthly period, so nobody loses time they bought; short enough
 * that a cancelled plan cannot be held free forever.
 */
const UNKNOWN_PERIOD_GRACE_DAYS = 31;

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
    private readonly billingMail: BillingMailService,
  ) {}

  private get enabled(): boolean {
    return this.config.get('SUBSCRIPTION_SWEEP_ENABLED', { infer: true });
  }

  private get reminderLeadDays(): number {
    return this.config.get('RENEWAL_REMINDER_LEAD_DAYS', { infer: true });
  }

  @Cron(CronExpression.EVERY_HOUR, { name: 'subscription-expiry' })
  async sweep(): Promise<void> {
    if (!this.enabled) return;

    try {
      const expired = await this.expireDue();

      if (expired > 0) {
        this.logger.log(`Expired ${expired} cancelled subscription(s)`);
      }

      // After expiry, so a subscription ending this hour is not also told it is
      // about to renew.
      const reminded = await this.sendRenewalReminders();

      if (reminded > 0) {
        this.logger.log(`Sent ${reminded} renewal reminder(s)`);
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
   * A null `renewsAt` is measured from `updatedAt` instead — which the
   * cancellation itself set, so the grace runs from the moment they cancelled.
   * It should not happen, but it did: Stripe stopped reporting the period end
   * where we were reading it, so every cancellation recorded null and every
   * cancelling customer was expired on the next sweep. Treating unknown as
   * "due immediately" turns one upstream change into revoked paid access,
   * which is the more expensive way to be wrong.
   */
  async expireDue(now = new Date()): Promise<number> {
    const graceCutoff = new Date(
      now.getTime() - UNKNOWN_PERIOD_GRACE_DAYS * 24 * 60 * 60 * 1000,
    );

    const due = {
      cancelAtPeriodEnd: true,
      OR: [
        { renewsAt: { lte: now } },
        { renewsAt: null, updatedAt: { lte: graceCutoff } },
      ],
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

    // Named against the plan they *had*, read before the update overwrote it.
    for (const subscription of affected) {
      await this.billingMail.sendExpired(
        subscription.userId,
        subscription.plan,
      );
    }

    return count;
  }

  /**
   * Advance notice before a renewal charge.
   *
   * Idempotent without a marker column: the window is anchored to `renewsAt`,
   * which the renewal itself moves forward. Once a subscription renews its new
   * `renewsAt` is a year or a month out, so it cannot fall back into the same
   * window and be reminded twice.
   *
   * The one-hour width matches the sweep interval exactly — narrower and a
   * subscription could fall between two runs and be missed, wider and it would
   * be caught by two consecutive runs and mailed twice.
   */
  async sendRenewalReminders(now = new Date()): Promise<number> {
    const leadDays = this.reminderLeadDays;
    const windowStart = new Date(
      now.getTime() + leadDays * 24 * 60 * 60 * 1000,
    );
    const windowEnd = new Date(windowStart.getTime() + 60 * 60 * 1000);

    const due = await this.prisma.subscription.findMany({
      where: {
        status: SubStatus.active,
        // A subscription already set to cancel is not renewing, and telling
        // someone who cancelled that they are about to be charged is alarming
        // and wrong.
        cancelAtPeriodEnd: false,
        plan: { not: PlanTier.trial },
        renewsAt: { gte: windowStart, lt: windowEnd },
      },
      select: { userId: true, plan: true, renewsAt: true },
      take: 200,
    });

    let sent = 0;

    for (const subscription of due) {
      if (!subscription.renewsAt) continue;

      const delivered = await this.billingMail.sendRenewalReminder(
        subscription.userId,
        subscription.plan,
        subscription.renewsAt,
      );

      if (delivered) sent += 1;
    }

    return sent;
  }
}
