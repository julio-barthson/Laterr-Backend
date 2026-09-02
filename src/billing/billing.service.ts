import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { EnvironmentVariables } from '../config/env.validation';
import {
  BillingProvider,
  PlanTier,
  SubStatus,
} from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { BillingMailService } from './billing-mail.service';
import type { BillingEvent, BillingProviderAdapter } from './billing-provider';
import { PaystackProvider } from './paystack.provider';
import {
  PLANS,
  PURCHASABLE_TIERS,
  priceEnvKey,
  priceMinor,
  seatsFor,
  type BillingInterval,
  type PurchasableTier,
} from './plans';
import { StripeProvider } from './stripe.provider';

@Injectable()
export class BillingService implements OnApplicationBootstrap {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly stripe: StripeProvider,
    private readonly paystack: PaystackProvider,
    private readonly billingMail: BillingMailService,
  ) {}

  /**
   * Say at boot which processors can actually take money.
   *
   * A processor missing one key is indistinguishable at runtime from one that
   * was never meant to be enabled: `configured` is false either way, the
   * catalogue reports it unavailable, and the buy button quietly routes past
   * it. That is fine as a deliberate choice and invisible as a mistake — a
   * deployment with a full set of price ids and no secret key alongside them is
   * the second, and worth one line in the log.
   */
  onApplicationBootstrap(): void {
    const capabilities = this.capabilities();
    const live = Object.entries(capabilities)
      .filter(([, ok]) => ok)
      .map(([name]) => name);

    if (live.length === 0) {
      this.logger.warn(
        'No payment processor is configured — nobody can upgrade on this deployment',
      );
    } else {
      this.logger.log(`Payment processors live: ${live.join(', ')}`);
    }

    for (const [name, ok] of Object.entries(capabilities)) {
      if (ok) continue;

      // Price ids without keys is the tell: someone set this up and stopped.
      const configuredPrices = PURCHASABLE_TIERS.some((tier) =>
        (['monthly', 'yearly'] as const).some(
          (interval) =>
            process.env[
              priceEnvKey(name as 'stripe' | 'paystack', tier, interval)
            ],
        ),
      );

      if (configuredPrices) {
        this.logger.warn(
          `${name} has price identifiers but no usable keys, so it is switched off and those prices are ignored`,
        );
      }
    }
  }

  adapter(provider: BillingProvider): BillingProviderAdapter {
    return provider === BillingProvider.stripe ? this.stripe : this.paystack;
  }

  /** Which processors this deployment can actually take money through. */
  capabilities() {
    return {
      stripe: this.stripe.configured,
      paystack: this.paystack.configured,
    };
  }

  /** The catalogue, for the pricing page. */
  catalogue() {
    return {
      plans: Object.values(PLANS),
      providers: this.capabilities(),
    };
  }

  /**
   * Start a checkout and hand back the URL to send the customer to.
   *
   * The plan is resolved to a processor-side price here rather than accepted
   * from the client: a caller who could name their own price id could pay for
   * the cheapest plan and be granted the dearest.
   */
  async createCheckout(input: {
    userId: string;
    email: string;
    provider: BillingProvider;
    tier: PurchasableTier;
    interval: BillingInterval;
  }): Promise<{ url: string }> {
    const adapter = this.adapter(input.provider);

    if (!adapter.configured) {
      throw new ServiceUnavailableException(
        `${input.provider} is not configured on this deployment.`,
      );
    }

    const key = priceEnvKey(input.provider, input.tier, input.interval);
    const priceId = process.env[key];

    if (!priceId) {
      // A missing price is a deployment error, not a user error — say which
      // variable, because the alternative is a silent 500 at the till.
      this.logger.error(`Missing price identifier: ${key}`);

      throw new ServiceUnavailableException(
        'That plan is not available for purchase yet.',
      );
    }

    const frontend = this.config.get('FRONTEND_URL', { infer: true });

    return adapter.createCheckout({
      userId: input.userId,
      email: input.email,
      priceId,
      amountMinor: priceMinor(input.tier, input.interval),
      successUrl: `${frontend}/settings?billing=success`,
      cancelUrl: `${frontend}/pricing?billing=cancelled`,
      metadata: {
        userId: input.userId,
        plan: input.tier,
        interval: input.interval,
      },
    });
  }

  /**
   * Settle a checkout the customer has just come back from.
   *
   * Called from the return page rather than by the processor. Everything about
   * granting a plan used to hang off the webhook alone, which meant it could
   * not work at all on a machine the processor cannot reach — you paid, came
   * back, and watched a spinner over a completed transaction. It is also the
   * only recourse in production when a delivery is late or lost.
   *
   * The state is read back from the processor's own API, so this trusts no
   * input beyond the reference: the client says *which* checkout to look at and
   * nothing about what it was worth. The plan comes from the metadata we set at
   * checkout, and the amount was fixed by the price id then.
   *
   * `handleEvent` is reused rather than reimplemented, so this shares the
   * webhook's idempotency: the WebhookEvent insert is what stops a customer
   * refreshing the return page into a second month of access.
   */
  async verifyReturn(input: {
    userId: string;
    provider: BillingProvider;
    reference: string;
  }): Promise<{ activated: boolean }> {
    const adapter = this.adapter(input.provider);

    if (!adapter.configured) {
      throw new ServiceUnavailableException(
        `${input.provider} is not configured on this deployment.`,
      );
    }

    const event = await adapter.verifyReturn(input.reference);

    // Not yet paid. An ordinary answer while a bank transfer settles, so the
    // caller keeps polling rather than showing a failure.
    if (!event) return { activated: false };

    // A reference is not a secret and is guessable in neither direction, but
    // it does travel through the browser. Refusing one that belongs to someone
    // else keeps this endpoint from being a way to poke at other people's
    // checkouts — and a mismatch is a bug worth seeing, not a thing to serve.
    if (event.userId && event.userId !== input.userId) {
      this.logger.warn(
        `User ${input.userId} tried to verify a ${input.provider} checkout belonging to ${event.userId}`,
      );

      throw new ForbiddenException('That checkout belongs to another account');
    }

    // Attributed explicitly for the case where the processor returned no
    // metadata: `resolveUserId` would otherwise fall back to matching stored
    // processor ids, and on a *first* purchase there is no row to match yet.
    await this.handleEvent(input.provider, { ...event, userId: input.userId });

    return { activated: true };
  }

  /**
   * Handle one verified delivery, exactly once.
   *
   * The signature check happens in the controller; by here the delivery is
   * known genuine. What remains is that both processors retry, so the same
   * event arrives repeatedly — the unique insert below is what makes a repeat
   * a no-op rather than a second month of access.
   */
  async handleEvent(
    provider: BillingProvider,
    event: BillingEvent,
  ): Promise<{ handled: boolean }> {
    if (!event.externalId) {
      throw new BadRequestException('Webhook payload carried no event id');
    }

    try {
      await this.prisma.webhookEvent.create({
        data: {
          provider,
          externalId: event.externalId,
          eventType: event.rawType,
        },
      });
    } catch (error) {
      // P2002 is the unique violation: we have seen this delivery already.
      if (this.isUniqueViolation(error)) {
        this.logger.log(`Ignored a replayed ${provider} webhook`);
        return { handled: false };
      }

      throw error;
    }

    try {
      await this.apply(provider, event);

      await this.markProcessed(provider, event.externalId, null);

      return { handled: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      // Recorded rather than swallowed: the row is the only trace of a delivery
      // we accepted and then failed to act on, and it is what a replay works
      // from once the cause is fixed.
      await this.markProcessed(provider, event.externalId, message);

      throw error;
    }
  }

  private async apply(
    provider: BillingProvider,
    event: BillingEvent,
  ): Promise<void> {
    if (event.kind === 'ignored') return;

    const userId = await this.resolveUserId(provider, event);

    if (!userId) {
      this.logger.warn(
        `${provider} ${event.rawType} could not be attributed to a user; skipping`,
      );
      return;
    }

    switch (event.kind) {
      case 'subscription_active':
        await this.activate(provider, event, userId);
        break;

      case 'subscription_cancelled':
        await this.cancel(event, userId);
        break;

      case 'payment_failed':
        await this.markPastDue(userId);
        break;
    }
  }

  /**
   * Whose subscription this event is about.
   *
   * Metadata is the happy path, but it is not on every event. Neither processor
   * copies subscription metadata onto *invoices*, and a Stripe invoice has no
   * `client_reference_id` either — so `invoice.payment_failed` arrived with no
   * userId and was dropped every time, meaning `past_due` was never set and the
   * card-declined email was never sent. Renewal charges have the same shape.
   *
   * The stored processor ids are the fallback: by the time an invoice fails
   * there is necessarily a subscription row holding the id it belongs to.
   */
  private async resolveUserId(
    provider: BillingProvider,
    event: BillingEvent,
  ): Promise<string | null> {
    if (event.userId) {
      // The user may have been deleted between paying and the hook arriving.
      const user = await this.prisma.user.findUnique({
        where: { id: event.userId },
        select: { id: true },
      });

      if (user) return user.id;

      this.logger.warn(`${provider} event for unknown user ${event.userId}`);
    }

    // Without one of these there is nothing to match on, and an unconstrained
    // findFirst would happily return an arbitrary subscription.
    if (!event.subscriptionId && !event.customerId) return null;

    // Scoped by provider: the id spaces are unrelated, and matching a Paystack
    // subscription code against a Stripe one would attribute a payment failure
    // to a stranger.
    const match = await this.prisma.subscription.findFirst({
      where: {
        provider,
        ...(event.subscriptionId
          ? { providerSubscriptionId: event.subscriptionId }
          : { providerCustomerId: event.customerId }),
      },
      select: { userId: true },
    });

    return match?.userId ?? null;
  }

  private async activate(
    provider: BillingProvider,
    event: BillingEvent,
    userId: string,
  ): Promise<void> {
    const plan = event.plan ?? PlanTier.individual;

    const data = {
      plan,
      status: SubStatus.active,
      seats: seatsFor(plan),
      provider,
      // Reactivating after a cancellation must clear the flag, or the next
      // period-end sweep would drop a paying customer back to trial.
      cancelAtPeriodEnd: false,
      // All three are deliberately absent when the event does not carry them —
      // see below.
      ...(event.customerId ? { providerCustomerId: event.customerId } : {}),
      ...(event.subscriptionId
        ? { providerSubscriptionId: event.subscriptionId }
        : {}),
      ...(event.renewsAt ? { renewsAt: event.renewsAt } : {}),
    };

    // Read before writing so the email can be decided on the transition rather
    // than the end state. `subscription_active` also arrives for routine
    // updates — a renewal pushing `renewsAt` forward is the same event kind as
    // a first purchase, and confirming a subscription every month is spam.
    const previous = await this.prisma.subscription.findUnique({
      where: { userId },
      select: { plan: true, status: true },
    });

    // `renewsAt` is omitted from `data` rather than nulled when the event has
    // none, so an update cannot erase a date an earlier event established.
    // `checkout.session.completed` carries no period end at all and routinely
    // arrives *after* `customer.subscription.created`, which does — writing null
    // here would blank it, and the sweeper treats a cancelled row with no
    // renewsAt as one to expire.
    //
    // The two processor ids are omitted on the same grounds, which the
    // return-from-checkout path made load-bearing: a Paystack transaction
    // verifies as successful before its subscription exists, so `verifyReturn`
    // produces an activation with no subscription code. Nulling would have
    // erased the code a `subscription.create` webhook had already stored,
    // leaving `cancelOwn` with nothing to disable and the customer unable to
    // cancel their own plan.
    //
    // On create there is nothing to preserve, so an explicit null is correct.
    await this.prisma.subscription.upsert({
      where: { userId },
      create: {
        userId,
        renewsAt: null,
        providerCustomerId: null,
        providerSubscriptionId: null,
        ...data,
      },
      update: data,
    });

    const isNew = !previous || previous.status !== SubStatus.active;
    const changedPlan = previous?.plan !== plan;

    if (isNew || changedPlan) {
      await this.billingMail.sendActivated(
        userId,
        plan,
        seatsFor(plan),
        event.renewsAt ?? null,
      );
    }
  }

  /**
   * A cancellation records the end date and changes nothing else.
   *
   * Notably it does *not* set `status: canceled`. Entitlement is gated on the
   * status — PlanAccessService only counts `active` and `trialing` — so writing
   * it here would revoke Teams and Roles the instant someone cancelled, taking
   * away time they had already paid for. That is the exact thing
   * `cancelAtPeriodEnd` exists to prevent.
   *
   * This mirrors how Stripe itself models it: a cancelled subscription stays
   * `active` with `cancel_at_period_end` set until it genuinely lapses.
   * SubscriptionSweeperService is what flips both at `renewsAt`.
   */
  private async cancel(event: BillingEvent, userId: string): Promise<void> {
    // Only rows not already flagged, so a repeated cancellation webhook cannot
    // produce a second confirmation. The count is the transition.
    const { count } = await this.prisma.subscription.updateMany({
      where: { userId, cancelAtPeriodEnd: false },
      data: {
        cancelAtPeriodEnd: true,
        ...(event.renewsAt ? { renewsAt: event.renewsAt } : {}),
      },
    });

    if (count === 0) return;

    const subscription = await this.prisma.subscription.findUnique({
      where: { userId },
      select: { plan: true, renewsAt: true },
    });

    if (subscription) {
      if (!subscription.renewsAt) {
        // Not fatal — the sweeper falls back to a grace period — but it means
        // the cancellation email cannot name the date access ends, and that is
        // worth seeing in the logs rather than inferring from a vague email.
        this.logger.warn(
          `Cancelled ${userId} with no period end recorded; falling back to grace period`,
        );
      }

      await this.billingMail.sendCancelled(
        userId,
        subscription.plan,
        subscription.renewsAt,
      );
    }
  }

  private async markPastDue(userId: string): Promise<void> {
    // Not a downgrade: processors retry a failed charge for days, and pulling
    // access on the first failure would punish an expired card.
    //
    // Scoped to rows that are not already past due, which makes the update
    // itself the transition test. Both processors fire payment_failed on every
    // retry attempt, so an unguarded send would mail the same customer four or
    // five times about one expired card.
    const { count } = await this.prisma.subscription.updateMany({
      where: { userId, status: { not: SubStatus.past_due } },
      data: { status: SubStatus.past_due },
    });

    if (count === 0) return;

    const subscription = await this.prisma.subscription.findUnique({
      where: { userId },
      select: { plan: true },
    });

    if (subscription) {
      await this.billingMail.sendPaymentFailed(userId, subscription.plan);
    }
  }

  /** Stop a subscription renewing, at the customer's request. */
  async cancelOwn(userId: string): Promise<{ ok: true }> {
    const subscription = await this.prisma.subscription.findUnique({
      where: { userId },
      select: { provider: true, providerSubscriptionId: true },
    });

    if (!subscription?.provider || !subscription.providerSubscriptionId) {
      throw new BadRequestException(
        'There is no active subscription to cancel',
      );
    }

    await this.adapter(subscription.provider).cancelAtPeriodEnd(
      subscription.providerSubscriptionId,
    );

    // Not written here — the processor's webhook is the single source of truth
    // for subscription state, and it will arrive momentarily. Writing both
    // would race, and the local write would sometimes win with stale data.
    return { ok: true };
  }

  private async markProcessed(
    provider: BillingProvider,
    externalId: string,
    error: string | null,
  ): Promise<void> {
    await this.prisma.webhookEvent.updateMany({
      where: { provider, externalId },
      data: { processedAt: new Date(), error: error?.slice(0, 500) ?? null },
    });
  }

  private isUniqueViolation(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002'
    );
  }
}
