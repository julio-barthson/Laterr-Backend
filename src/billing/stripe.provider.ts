import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';

import type { EnvironmentVariables } from '../config/env.validation';
import { PlanTier } from '../generated/prisma/enums';
import {
  signaturesMatch,
  type BillingEvent,
  type BillingProviderAdapter,
  type CheckoutRequest,
} from './billing-provider';
import { isPurchasableTier } from './plans';

const API = 'https://api.stripe.com/v1';

/**
 * How much clock skew a signature may carry.
 *
 * Stripe signs a timestamp alongside the body precisely so a captured delivery
 * cannot be replayed forever. Without checking it, the signature alone would
 * stay valid indefinitely.
 */
const TOLERANCE_SECONDS = 300;

interface StripeEvent {
  id?: string;
  type?: string;
  data?: { object?: Record<string, unknown> };
}

/**
 * When the current paid period ends, in Unix seconds.
 *
 * Stripe moved `current_period_end` off the subscription and onto each
 * subscription *item* in the 2025-03-31 basil API version. We pin no
 * `Stripe-Version`, so which shape arrives depends on the account's default —
 * and a new account gets the newer one, where reading the subscription field
 * alone yields `undefined` forever. Both are read so either version works.
 *
 * Items first: on the versions that have both, the item is the authoritative
 * one. Only single-price subscriptions are sold here, so the first item is the
 * whole subscription.
 */
function currentPeriodEnd(object: Record<string, unknown>): unknown {
  const items = (object.items ?? {}) as {
    data?: Array<Record<string, unknown>>;
  };
  const fromItem = items.data?.[0]?.current_period_end;

  return fromItem ?? object.current_period_end;
}

@Injectable()
export class StripeProvider implements BillingProviderAdapter {
  private readonly logger = new Logger(StripeProvider.name);

  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  get configured(): boolean {
    return Boolean(this.secretKey && this.webhookSecret);
  }

  private get secretKey(): string | undefined {
    return this.config.get('STRIPE_SECRET_KEY', { infer: true });
  }

  private get webhookSecret(): string | undefined {
    return this.config.get('STRIPE_WEBHOOK_SECRET', { infer: true });
  }

  async createCheckout(request: CheckoutRequest): Promise<{ url: string }> {
    const form = new URLSearchParams({
      mode: 'subscription',
      'line_items[0][price]': request.priceId,
      'line_items[0][quantity]': '1',
      // Stripe substitutes the template on the redirect, which is the only way
      // the app learns which session the returning customer just paid for.
      // `verifyReturn` needs it; without it the app can do nothing but wait for
      // a webhook. The braces are percent-encoded by URLSearchParams and
      // decoded by Stripe before substitution, so the template still matches.
      success_url: `${request.successUrl}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: request.cancelUrl,
      customer_email: request.email,
      // Stripe echoes this on the session; it is the tie back to our user.
      client_reference_id: request.userId,
    });

    // Metadata is set on the *subscription* as well as the session, because
    // later lifecycle events (renewal, cancellation) carry the subscription
    // only — without this they would arrive with no idea whose they are.
    for (const [key, value] of Object.entries(request.metadata)) {
      form.set(`metadata[${key}]`, value);
      form.set(`subscription_data[metadata][${key}]`, value);
    }

    const session = await this.post<{ url?: string }>(
      '/checkout/sessions',
      form,
    );

    if (!session.url) {
      throw new Error('Stripe returned a checkout session with no URL');
    }

    return { url: session.url };
  }

  /**
   * Stripe-Signature is `t=<unix>,v1=<hex>,v1=<hex>…`, and the signed payload
   * is `${t}.${rawBody}`. Multiple v1 values appear during secret rotation, so
   * a match against any one of them is a pass.
   */
  verifySignature(
    rawBody: Buffer,
    signatureHeader: string | undefined,
  ): boolean {
    const secret = this.webhookSecret;

    if (!secret || !signatureHeader) return false;

    const parts = signatureHeader.split(',').map((part) => part.trim());
    const timestamp = parts.find((part) => part.startsWith('t='))?.slice(2);

    const provided = parts
      .filter((part) => part.startsWith('v1='))
      .map((part) => part.slice(3));

    if (!timestamp || provided.length === 0) return false;

    const age = Math.abs(Date.now() / 1000 - Number(timestamp));

    if (!Number.isFinite(age) || age > TOLERANCE_SECONDS) {
      this.logger.warn(
        'Rejected a Stripe webhook outside the tolerance window',
      );
      return false;
    }

    const expected = createHmac('sha256', secret)
      .update(`${timestamp}.${rawBody.toString('utf8')}`)
      .digest('hex');

    return provided.some((candidate) => signaturesMatch(candidate, expected));
  }

  parseEvent(payload: unknown): BillingEvent {
    const event = payload as StripeEvent;
    const object = event.data?.object ?? {};
    const type = event.type ?? 'unknown';

    const metadata = (object.metadata ?? {}) as Record<string, string>;
    const userId =
      metadata.userId ?? (object.client_reference_id as string | undefined);

    const base = {
      externalId: event.id ?? '',
      rawType: type,
      userId,
      plan: this.planFrom(metadata.plan),
      customerId: object.customer as string | undefined,
    };

    switch (type) {
      case 'checkout.session.completed':
        return {
          ...base,
          kind: 'subscription_active',
          subscriptionId: object.subscription as string | undefined,
        };

      case 'customer.subscription.created':
      case 'customer.subscription.updated': {
        const status = object.status as string | undefined;

        // `updated` also fires for cancellations and lapses, so the status is
        // what decides — not the event name.
        const active = status === 'active' || status === 'trialing';

        return {
          ...base,
          kind: active ? 'subscription_active' : 'subscription_cancelled',
          subscriptionId: object.id as string | undefined,
          renewsAt: this.toDate(currentPeriodEnd(object)),
        };
      }

      case 'customer.subscription.deleted':
        return {
          ...base,
          kind: 'subscription_cancelled',
          subscriptionId: object.id as string | undefined,
          renewsAt: this.toDate(currentPeriodEnd(object)),
        };

      case 'invoice.payment_failed':
        return {
          ...base,
          kind: 'payment_failed',
          subscriptionId: object.subscription as string | undefined,
        };

      default:
        return { ...base, kind: 'ignored' };
    }
  }

  /**
   * Pull one checkout session back from Stripe and read it as an activation.
   *
   * The session id reaches us because `createCheckout` puts Stripe's
   * `{CHECKOUT_SESSION_ID}` template on the success URL — Stripe substitutes it
   * on the redirect, so the customer arrives back carrying the id of the thing
   * they just paid for.
   *
   * The subscription is expanded rather than fetched separately: the session
   * alone holds only its id, and `renewsAt` lives on the subscription's items.
   * Without it the sweeper has no period end to work from.
   *
   * Unlike Paystack, the id here cannot match the eventual webhook's — that is
   * a Stripe-generated `evt_…` we have no way to predict — so both may be
   * applied. Harmless: `activate` is an upsert and its email is guarded on the
   * transition, so the second one changes nothing and sends nothing.
   */
  async verifyReturn(sessionId: string): Promise<BillingEvent | null> {
    const session = await this.get<Record<string, unknown>>(
      `/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=subscription`,
    );

    // 'unpaid' covers a session still processing and one that never completed.
    if (session.payment_status !== 'paid' && session.status !== 'complete') {
      return null;
    }

    const metadata = (session.metadata ?? {}) as Record<string, string>;

    // Expanded when Stripe returned the object, a bare id string when the
    // expansion was dropped — read both so a missing expansion degrades to no
    // renewsAt rather than a crash.
    const subscription =
      typeof session.subscription === 'object' && session.subscription !== null
        ? (session.subscription as Record<string, unknown>)
        : undefined;

    const subscriptionId =
      (subscription?.id as string | undefined) ??
      (typeof session.subscription === 'string'
        ? session.subscription
        : undefined);

    return {
      externalId: `checkout.session.completed:${sessionId}`,
      rawType: 'checkout.session.completed',
      kind: 'subscription_active',
      userId:
        metadata.userId ?? (session.client_reference_id as string | undefined),
      plan: this.planFrom(metadata.plan),
      customerId: this.customerId(session.customer),
      subscriptionId,
      renewsAt: subscription
        ? this.toDate(currentPeriodEnd(subscription))
        : undefined,
    };
  }

  /** `customer` is an id, or the whole object when something expanded it. */
  private customerId(value: unknown): string | undefined {
    if (typeof value === 'string') return value;

    if (typeof value === 'object' && value !== null) {
      const id = (value as Record<string, unknown>).id;

      return typeof id === 'string' ? id : undefined;
    }

    return undefined;
  }

  async cancelAtPeriodEnd(subscriptionId: string): Promise<void> {
    await this.post(
      `/subscriptions/${encodeURIComponent(subscriptionId)}`,
      new URLSearchParams({ cancel_at_period_end: 'true' }),
    );
  }

  private async post<T>(path: string, form: URLSearchParams): Promise<T> {
    return this.request<T>(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
  }

  private async get<T>(path: string): Promise<T> {
    return this.request<T>(path, { method: 'GET' });
  }

  private async request<T>(path: string, init: RequestInit): Promise<T> {
    const response = await fetch(`${API}${path}`, {
      ...init,
      headers: {
        ...init.headers,
        Authorization: `Bearer ${this.secretKey ?? ''}`,
      },
    });

    const body = (await response.json()) as T & {
      error?: { message?: string };
    };

    if (!response.ok) {
      throw new Error(
        body.error?.message ?? `Stripe request failed with ${response.status}`,
      );
    }

    return body;
  }

  private planFrom(value: string | undefined): PlanTier | undefined {
    return value && isPurchasableTier(value) ? value : undefined;
  }

  private toDate(value: unknown): Date | undefined {
    // Stripe sends seconds; Date wants milliseconds.
    return typeof value === 'number' ? new Date(value * 1000) : undefined;
  }
}
