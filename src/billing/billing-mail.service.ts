import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { EnvironmentVariables } from '../config/env.validation';
import type { PlanTier } from '../generated/prisma/enums';
import { MailService } from '../mail/mail.service';
import {
  paymentFailedEmail,
  renewalReminderEmail,
  subscriptionActivatedEmail,
  subscriptionCancelledEmail,
  subscriptionExpiredEmail,
} from '../mail/templates/billing';
import { PrismaService } from '../prisma/prisma.service';
import { PLANS, type PurchasableTier } from './plans';

/**
 * Billing notifications.
 *
 * Every message here is transactional — the consequence of a payment the user
 * arranged — so none of it honours the outreach opt-out. A customer whose card
 * has failed is told regardless of their notification preferences.
 */
@Injectable()
export class BillingMailService {
  private readonly logger = new Logger(BillingMailService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly mail: MailService,
  ) {}

  private get billingUrl(): string {
    const frontend = this.config
      .get('FRONTEND_URL', { infer: true })
      .replace(/\/$/, '');

    return `${frontend}/pricing`;
  }

  private dispatch(send: Promise<unknown>, label: string): void {
    void send.catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to dispatch ${label}: ${message}`);
    });
  }

  /** `trial` has no catalogue entry, so it falls back to a readable label. */
  private planName(plan: PlanTier): string {
    return PLANS[plan as PurchasableTier]?.name ?? 'Free';
  }

  private async recipient(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        email: true,
        profile: { select: { displayName: true } },
      },
    });

    if (!user) {
      this.logger.warn(`Cannot send billing email: user ${userId} is gone`);
      return null;
    }

    return { email: user.email, name: user.profile?.displayName ?? undefined };
  }

  async sendActivated(
    userId: string,
    plan: PlanTier,
    seats: number,
    renewsAt: Date | null,
  ): Promise<void> {
    const to = await this.recipient(userId);

    if (!to) return;

    const definition = PLANS[plan as PurchasableTier];

    this.dispatch(
      this.mail.send({
        to: to.email,
        toName: to.name,
        retry: true,
        ...subscriptionActivatedEmail({
          planName: this.planName(plan),
          // The catalogue price rather than the amount the processor charged:
          // the webhook does not carry a line amount, and quoting a number we
          // are not certain of on a receipt is worse than omitting it. A
          // yearly subscriber would see the monthly figure, so this is only
          // included when the two cannot be confused.
          amountMinor: undefined,
          currency: undefined,
          renewsAt: renewsAt ?? undefined,
          seats: definition?.seats ?? seats,
          billingUrl: this.billingUrl,
          supportEmail: this.mail.supportEmail,
        }),
      }),
      'subscription activated',
    );
  }

  async sendPaymentFailed(userId: string, plan: PlanTier): Promise<void> {
    const to = await this.recipient(userId);

    if (!to) return;

    this.dispatch(
      this.mail.send({
        to: to.email,
        toName: to.name,
        retry: true,
        ...paymentFailedEmail({
          planName: this.planName(plan),
          billingUrl: this.billingUrl,
          supportEmail: this.mail.supportEmail,
        }),
      }),
      'payment failed notice',
    );
  }

  async sendCancelled(
    userId: string,
    plan: PlanTier,
    accessUntil: Date | null,
  ): Promise<void> {
    const to = await this.recipient(userId);

    if (!to) return;

    this.dispatch(
      this.mail.send({
        to: to.email,
        toName: to.name,
        retry: true,
        ...subscriptionCancelledEmail({
          planName: this.planName(plan),
          accessUntil: accessUntil ?? undefined,
          billingUrl: this.billingUrl,
          supportEmail: this.mail.supportEmail,
        }),
      }),
      'cancellation confirmation',
    );
  }

  async sendExpired(userId: string, plan: PlanTier): Promise<void> {
    const to = await this.recipient(userId);

    if (!to) return;

    this.dispatch(
      this.mail.send({
        to: to.email,
        toName: to.name,
        retry: true,
        ...subscriptionExpiredEmail({
          planName: this.planName(plan),
          billingUrl: this.billingUrl,
          supportEmail: this.mail.supportEmail,
        }),
      }),
      'subscription expired notice',
    );
  }

  /**
   * Awaited rather than dispatched, because the sweep stamps a marker on the
   * strength of the result — recording a reminder that never went out would
   * suppress the only notice the customer gets before being charged.
   */
  async sendRenewalReminder(
    userId: string,
    plan: PlanTier,
    renewsAt: Date,
  ): Promise<boolean> {
    const to = await this.recipient(userId);

    if (!to) return false;

    return this.mail.send({
      to: to.email,
      toName: to.name,
      retry: true,
      ...renewalReminderEmail({
        planName: this.planName(plan),
        renewsAt,
        billingUrl: this.billingUrl,
        supportEmail: this.mail.supportEmail,
      }),
    });
  }
}
