import { Injectable } from '@nestjs/common';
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

const API = 'https://api.paystack.co';

interface PaystackEvent {
  event?: string;
  id?: number;
  data?: Record<string, unknown>;
}

/**
 * A payload field as a string, or empty if it is not a scalar.
 *
 * The idempotency key is built from untrusted JSON, and interpolating an object
 * would yield `[object Object]` — which is stable enough to look fine and would
 * quietly collide every delivery of that shape into one.
 */
function scalar(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint') {
    return String(value);
  }

  return '';
}

/**
 * The subscription code, wherever this event shape happens to keep it.
 *
 * Subscription and charge events carry `subscription_code` at the top of
 * `data`; invoice events nest the whole subscription object under
 * `data.subscription` instead. Reading only the flat field left every
 * `invoice.payment_failed` with no subscription id — and therefore nothing to
 * attribute it to once metadata is absent, which on renewal invoices it is.
 */
function subscriptionCode(data: Record<string, unknown>): string | undefined {
  const flat = data.subscription_code;

  if (typeof flat === 'string') return flat;

  const nested = (data.subscription ?? {}) as Record<string, unknown>;
  const code = nested.subscription_code;

  return typeof code === 'string' ? code : undefined;
}

/**
 * Paystack: cards, bank transfer and mobile money across Africa.
 *
 * Two differences from Stripe worth knowing. Its webhooks are signed with the
 * *secret key* rather than a separate webhook secret, and deliveries carry no
 * reliable event id — so the idempotency key is derived from the payload
 * instead. See `parseEvent`.
 */
@Injectable()
export class PaystackProvider implements BillingProviderAdapter {
  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  get configured(): boolean {
    return Boolean(this.secretKey);
  }

  private get secretKey(): string | undefined {
    return this.config.get('PAYSTACK_SECRET_KEY', { infer: true });
  }

  async createCheckout(request: CheckoutRequest): Promise<{ url: string }> {
    const body = await this.post<{
      data?: { authorization_url?: string };
    }>('/transaction/initialize', {
      email: request.email,
      amount: request.amountMinor,
      plan: request.priceId,
      callback_url: request.successUrl,
      metadata: request.metadata,
    });

    const url = body.data?.authorization_url;

    if (!url) {
      throw new Error('Paystack returned no authorization URL');
    }

    return { url };
  }

  /**
   * HMAC-SHA512 of the raw body, keyed with the secret key, hex encoded.
   *
   * Paystack has no timestamp in the signature, so unlike Stripe there is no
   * replay window to enforce here — the WebhookEvent uniqueness check is what
   * stops a captured delivery being replayed.
   */
  verifySignature(
    rawBody: Buffer,
    signatureHeader: string | undefined,
  ): boolean {
    const secret = this.secretKey;

    if (!secret || !signatureHeader) return false;

    const expected = createHmac('sha512', secret).update(rawBody).digest('hex');

    return signaturesMatch(signatureHeader, expected);
  }

  parseEvent(payload: unknown): BillingEvent {
    const event = payload as PaystackEvent;
    const data = event.data ?? {};
    const type = event.event ?? 'unknown';

    const metadata = (data.metadata ?? {}) as Record<string, string>;
    const customer = (data.customer ?? {}) as Record<string, unknown>;

    const code = subscriptionCode(data);

    const base = {
      // Paystack does not send a stable event id on every hook. The reference
      // is unique per transaction, the invoice code per invoice and the
      // subscription code per subscription, so combining them with the event
      // name gives a key that is stable across retries of the *same* delivery
      // without colliding across deliveries.
      externalId: `${type}:${scalar(data.reference) || scalar(data.invoice_code) || code || scalar(data.id)}`,
      rawType: type,
      userId: metadata.userId,
      plan: this.planFrom(metadata.plan),
      customerId: customer.customer_code as string | undefined,
    };

    switch (type) {
      case 'charge.success':
      case 'subscription.create':
        return {
          ...base,
          kind: 'subscription_active',
          subscriptionId: code,
          renewsAt: this.toDate(data.next_payment_date),
        };

      case 'subscription.not_renew':
      case 'subscription.disable':
        return {
          ...base,
          kind: 'subscription_cancelled',
          subscriptionId: code,
          renewsAt: this.toDate(data.next_payment_date),
        };

      case 'invoice.payment_failed':
        return {
          ...base,
          kind: 'payment_failed',
          subscriptionId: code,
        };

      default:
        return { ...base, kind: 'ignored' };
    }
  }

  /**
   * Pull one transaction back from Paystack and read it as an activation.
   *
   * Paystack appends `?trxref=…&reference=…` to the callback URL, so the
   * reference is in hand the moment the customer lands back on the app — this
   * turns that into the same `subscription_active` event the webhook would have
   * produced.
   *
   * The `externalId` is deliberately identical to the one `parseEvent` builds
   * for `charge.success`. That is what makes this safe to race: whichever of
   * the two arrives second hits the WebhookEvent unique index and is discarded,
   * so a customer is never granted a second period for one payment.
   *
   * A transaction verifies as `success` before the subscription exists, so
   * there is often no subscription code here yet. That is why `activate` leaves
   * the stored processor ids alone when an event carries none — the
   * `subscription.create` webhook fills them in afterwards.
   */
  async verifyReturn(reference: string): Promise<BillingEvent | null> {
    const body = await this.get<{ data?: Record<string, unknown> }>(
      `/transaction/verify/${encodeURIComponent(reference)}`,
    );

    const data = body.data ?? {};

    // 'abandoned', 'failed', 'ongoing' — all mean "no plan yet", not an error.
    if (data.status !== 'success') return null;

    const metadata = (data.metadata ?? {}) as Record<string, string>;
    const customer = (data.customer ?? {}) as Record<string, unknown>;

    return {
      externalId: `charge.success:${scalar(data.reference) || reference}`,
      rawType: 'charge.success',
      kind: 'subscription_active',
      userId: metadata.userId,
      plan: this.planFrom(metadata.plan),
      customerId: customer.customer_code as string | undefined,
      subscriptionId: subscriptionCode(data),
      renewsAt: this.toDate(data.next_payment_date),
    };
  }

  /**
   * Paystack cancels by *disabling* a subscription, which needs the email token
   * alongside the code. The token is fetched rather than stored: it is a
   * credential, and keeping it would be one more secret at rest for no gain.
   */
  async cancelAtPeriodEnd(subscriptionId: string): Promise<void> {
    const details = await this.get<{
      data?: { email_token?: string };
    }>(`/subscription/${encodeURIComponent(subscriptionId)}`);

    const token = details.data?.email_token;

    if (!token) {
      throw new Error('Paystack subscription has no email token');
    }

    await this.post('/subscription/disable', {
      code: subscriptionId,
      token,
    });
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  private async get<T>(path: string): Promise<T> {
    return this.request<T>(path, { method: 'GET' });
  }

  private async request<T>(path: string, init: RequestInit): Promise<T> {
    const response = await fetch(`${API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.secretKey ?? ''}`,
        'Content-Type': 'application/json',
      },
    });

    const body = (await response.json()) as T & { message?: string };

    if (!response.ok) {
      throw new Error(
        body.message ?? `Paystack request failed with ${response.status}`,
      );
    }

    return body;
  }

  private planFrom(value: string | undefined): PlanTier | undefined {
    return value && isPurchasableTier(value) ? value : undefined;
  }

  private toDate(value: unknown): Date | undefined {
    if (typeof value !== 'string') return undefined;

    const date = new Date(value);

    return Number.isNaN(date.getTime()) ? undefined : date;
  }
}
