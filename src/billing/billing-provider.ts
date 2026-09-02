import { PlanTier } from '../generated/prisma/enums';

/**
 * What Laterr needs from a payment processor.
 *
 * Two are implemented: Stripe for cards globally, Paystack for cards, bank
 * transfer and mobile money across Africa. They differ enough in shape that the
 * orchestration would be unreadable inline, and narrow enough that this is the
 * whole surface.
 */

export interface CheckoutRequest {
  userId: string;
  email: string;
  /** Processor-side price/plan identifier, from the environment. */
  priceId: string;
  /** Minor units. Paystack charges an amount; Stripe reads it off the price. */
  amountMinor: number;
  successUrl: string;
  cancelUrl: string;
  /** Carried through the processor and read back off the webhook. */
  metadata: Record<string, string>;
}

/** What a processor event means to us, stripped of its native shape. */
export type BillingEventKind =
  | 'subscription_active'
  | 'subscription_cancelled'
  | 'payment_failed'
  | 'ignored';

export interface BillingEvent {
  /** The processor's own event id, for idempotency. */
  externalId: string;
  /** The processor's event name, kept verbatim for the audit trail. */
  rawType: string;
  kind: BillingEventKind;
  /** Our user id, recovered from the metadata we set at checkout. */
  userId?: string;
  plan?: PlanTier;
  customerId?: string;
  subscriptionId?: string;
  /** When the paid period ends — what `cancelAtPeriodEnd` protects. */
  renewsAt?: Date;
}

export interface BillingProviderAdapter {
  /** Whether this deployment has the keys to use this processor at all. */
  readonly configured: boolean;

  /** Returns the URL to send the customer to. */
  createCheckout(request: CheckoutRequest): Promise<{ url: string }>;

  /**
   * Verify the delivery is genuinely from the processor.
   *
   * Takes the *raw* body: both processors sign the exact bytes they sent, so
   * re-serialising a parsed object produces a different string and every
   * signature fails. Returns false rather than throwing — an unverified
   * delivery is not an error, it is someone poking the endpoint.
   */
  verifySignature(
    rawBody: Buffer,
    signatureHeader: string | undefined,
  ): boolean;

  /** Translate a verified delivery into our own vocabulary. */
  parseEvent(payload: unknown): BillingEvent;

  /**
   * Ask the processor directly what happened to one checkout.
   *
   * The webhook is still the source of truth; this is the fallback for when it
   * has not arrived. It cannot arrive at all against a laptop, and in
   * production it can be minutes late or lost entirely — either way the
   * customer is already back on `/settings?billing=success` watching a spinner
   * over a payment that has genuinely cleared.
   *
   * `reference` is whatever the processor put on the return URL: a Paystack
   * transaction reference, a Stripe checkout session id. Pulling the state back
   * over an authenticated API call is as trustworthy as a signed delivery — the
   * bytes come from the processor either way — and the returned event is fed
   * through the same idempotent handler, so whichever wins the race, the second
   * one is a no-op.
   *
   * Returns null when the checkout has not been paid. That is the ordinary
   * "still processing" answer, not an error.
   */
  verifyReturn(reference: string): Promise<BillingEvent | null>;

  /** Stop a subscription renewing, keeping access until the period ends. */
  cancelAtPeriodEnd(subscriptionId: string): Promise<void>;
}

/**
 * Constant-time hex comparison for signatures.
 *
 * `===` on a MAC leaks its prefix through timing, which is enough to forge one
 * given patience. Length is compared first because a mismatch there is not
 * secret — the digest length is fixed by the algorithm.
 */
export function signaturesMatch(a: string, b: string): boolean {
  if (a.length !== b.length) return false;

  let diff = 0;

  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }

  return diff === 0;
}
