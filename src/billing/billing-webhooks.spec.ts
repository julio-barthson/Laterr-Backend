import { createHmac } from 'node:crypto';

import { signaturesMatch } from './billing-provider';
import { PaystackProvider } from './paystack.provider';
import { StripeProvider } from './stripe.provider';

const STRIPE_SECRET = 'whsec_test_secret';
const PAYSTACK_SECRET = 'sk_test_paystack_secret';

function stripe(env: Record<string, unknown> = {}) {
  const config = {
    get: jest.fn(
      (key: string) =>
        ({
          STRIPE_SECRET_KEY: 'sk_test_x',
          STRIPE_WEBHOOK_SECRET: STRIPE_SECRET,
          ...env,
        })[key],
    ),
  };

  return new StripeProvider(config as never);
}

function paystack(env: Record<string, unknown> = {}) {
  const config = {
    get: jest.fn(
      (key: string) => ({ PAYSTACK_SECRET_KEY: PAYSTACK_SECRET, ...env })[key],
    ),
  };

  return new PaystackProvider(config as never);
}

/** A correctly signed Stripe header for a body at a given time. */
function stripeHeader(body: string, secondsAgo = 0): string {
  const t = Math.floor(Date.now() / 1000) - secondsAgo;
  const v1 = createHmac('sha256', STRIPE_SECRET)
    .update(`${t}.${body}`)
    .digest('hex');

  return `t=${t},v1=${v1}`;
}

describe('signaturesMatch', () => {
  it('matches identical digests', () => {
    expect(signaturesMatch('abc123', 'abc123')).toBe(true);
  });

  it('rejects a differing digest of equal length', () => {
    expect(signaturesMatch('abc123', 'abc124')).toBe(false);
  });

  it('rejects differing lengths without throwing', () => {
    expect(signaturesMatch('abc', 'abcdef')).toBe(false);
  });
});

describe('StripeProvider.verifySignature', () => {
  const body = JSON.stringify({
    id: 'evt_1',
    type: 'checkout.session.completed',
  });
  const raw = Buffer.from(body);

  it('accepts a correctly signed delivery', () => {
    expect(stripe().verifySignature(raw, stripeHeader(body))).toBe(true);
  });

  it('rejects a body altered after signing', () => {
    // The whole point: a tampered payload must not pass.
    const header = stripeHeader(body);
    const tampered = Buffer.from(JSON.stringify({ id: 'evt_1', type: 'x' }));

    expect(stripe().verifySignature(tampered, header)).toBe(false);
  });

  it('rejects a signature made with another secret', () => {
    const t = Math.floor(Date.now() / 1000);
    const forged = createHmac('sha256', 'wrong-secret')
      .update(`${t}.${body}`)
      .digest('hex');

    expect(stripe().verifySignature(raw, `t=${t},v1=${forged}`)).toBe(false);
  });

  it('rejects a replayed delivery outside the tolerance window', () => {
    // Stripe signs a timestamp precisely so a captured delivery expires.
    expect(stripe().verifySignature(raw, stripeHeader(body, 600))).toBe(false);
  });

  it('accepts one just inside the window', () => {
    expect(stripe().verifySignature(raw, stripeHeader(body, 60))).toBe(true);
  });

  it('accepts when any v1 matches, for secret rotation', () => {
    const header = `${stripeHeader(body)},v1=${'0'.repeat(64)}`;

    expect(stripe().verifySignature(raw, header)).toBe(true);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['no timestamp', 'v1=abc'],
    ['no signature', 't=123'],
    ['nonsense', 'not-a-signature'],
  ])('rejects a %s header', (_label, header) => {
    expect(stripe().verifySignature(raw, header)).toBe(false);
  });

  it('rejects everything when no webhook secret is configured', () => {
    const provider = stripe({ STRIPE_WEBHOOK_SECRET: undefined });

    expect(provider.configured).toBe(false);
    expect(provider.verifySignature(raw, stripeHeader(body))).toBe(false);
  });
});

describe('PaystackProvider.verifySignature', () => {
  const body = JSON.stringify({ event: 'charge.success' });
  const raw = Buffer.from(body);
  const sign = (input: string, secret = PAYSTACK_SECRET) =>
    createHmac('sha512', secret).update(input).digest('hex');

  it('accepts a correctly signed delivery', () => {
    expect(paystack().verifySignature(raw, sign(body))).toBe(true);
  });

  it('rejects a body altered after signing', () => {
    expect(
      paystack().verifySignature(Buffer.from('{"event":"other"}'), sign(body)),
    ).toBe(false);
  });

  it('rejects a signature made with another secret', () => {
    expect(paystack().verifySignature(raw, sign(body, 'sk_wrong'))).toBe(false);
  });

  it('rejects a missing signature', () => {
    expect(paystack().verifySignature(raw, undefined)).toBe(false);
  });

  it('rejects everything when unconfigured', () => {
    const provider = paystack({ PAYSTACK_SECRET_KEY: undefined });

    expect(provider.configured).toBe(false);
    expect(provider.verifySignature(raw, sign(body))).toBe(false);
  });
});

describe('StripeProvider.parseEvent', () => {
  const withObject = (type: string, object: Record<string, unknown>) => ({
    id: 'evt_1',
    type,
    data: { object },
  });

  it('reads the user and plan out of metadata', () => {
    const event = stripe().parseEvent(
      withObject('checkout.session.completed', {
        subscription: 'sub_1',
        customer: 'cus_1',
        metadata: { userId: 'user-1', plan: 'family' },
      }),
    );

    expect(event).toMatchObject({
      kind: 'subscription_active',
      userId: 'user-1',
      plan: 'family',
      subscriptionId: 'sub_1',
      customerId: 'cus_1',
    });
  });

  it('falls back to client_reference_id when metadata is absent', () => {
    const event = stripe().parseEvent(
      withObject('checkout.session.completed', {
        client_reference_id: 'user-2',
      }),
    );

    expect(event.userId).toBe('user-2');
  });

  it('ignores a plan value that is not a purchasable tier', () => {
    // Metadata is attacker-influenced in principle; an unknown tier must not
    // become a free upgrade to something the catalogue does not sell.
    const event = stripe().parseEvent(
      withObject('checkout.session.completed', {
        metadata: { userId: 'u', plan: 'enterprise' },
      }),
    );

    expect(event.plan).toBeUndefined();
  });

  it('treats a subscription update to a dead status as a cancellation', () => {
    // `customer.subscription.updated` fires for lapses too, so the status
    // decides — not the event name.
    const event = stripe().parseEvent(
      withObject('customer.subscription.updated', {
        id: 'sub_1',
        status: 'canceled',
      }),
    );

    expect(event.kind).toBe('subscription_cancelled');
  });

  it('treats an active subscription update as active', () => {
    const event = stripe().parseEvent(
      withObject('customer.subscription.updated', {
        id: 'sub_1',
        status: 'active',
        current_period_end: 1788000000,
      }),
    );

    expect(event.kind).toBe('subscription_active');
    // Stripe sends seconds; a naive `new Date(value)` would land in 1970.
    expect(event.renewsAt?.getUTCFullYear()).toBe(2026);
  });

  it('reads the period end from the subscription item', () => {
    // Stripe moved current_period_end onto items in the 2025-03-31 basil
    // version, and we pin no Stripe-Version — so a current account sends only
    // this shape. Reading the old location alone left renewsAt permanently
    // null, and the sweeper then expired cancelling customers within the hour.
    const event = stripe().parseEvent(
      withObject('customer.subscription.updated', {
        id: 'sub_1',
        status: 'active',
        items: { data: [{ current_period_end: 1788000000 }] },
      }),
    );

    expect(event.renewsAt?.getUTCFullYear()).toBe(2026);
  });

  it('carries the period end on a deleted subscription', () => {
    const event = stripe().parseEvent(
      withObject('customer.subscription.deleted', {
        id: 'sub_1',
        items: { data: [{ current_period_end: 1788000000 }] },
      }),
    );

    expect(event.kind).toBe('subscription_cancelled');
    expect(event.renewsAt?.getUTCFullYear()).toBe(2026);
  });

  it('maps a failed invoice to payment_failed', () => {
    expect(
      stripe().parseEvent(
        withObject('invoice.payment_failed', { subscription: 'sub_1' }),
      ).kind,
    ).toBe('payment_failed');
  });

  it('ignores event types it does not handle', () => {
    expect(stripe().parseEvent(withObject('customer.created', {})).kind).toBe(
      'ignored',
    );
  });
});

describe('PaystackProvider.parseEvent', () => {
  it('maps charge.success to an active subscription', () => {
    const event = paystack().parseEvent({
      event: 'charge.success',
      data: {
        reference: 'ref_1',
        subscription_code: 'SUB_1',
        customer: { customer_code: 'CUS_1' },
        metadata: { userId: 'user-1', plan: 'individual' },
        next_payment_date: '2026-10-01T00:00:00.000Z',
      },
    });

    expect(event).toMatchObject({
      kind: 'subscription_active',
      userId: 'user-1',
      plan: 'individual',
      subscriptionId: 'SUB_1',
      customerId: 'CUS_1',
    });
    expect(event.renewsAt?.toISOString()).toBe('2026-10-01T00:00:00.000Z');
  });

  it('finds the subscription code nested inside an invoice', () => {
    // Invoice events nest the subscription rather than putting the code at the
    // top of `data`. Reading only the flat field left payment_failed with no
    // subscription id, and so nothing to attribute it to once metadata is
    // absent — which on a renewal invoice it always is.
    const event = paystack().parseEvent({
      event: 'invoice.payment_failed',
      data: {
        invoice_code: 'INV_1',
        subscription: { subscription_code: 'SUB_1' },
        customer: { customer_code: 'CUS_1' },
      },
    });

    expect(event).toMatchObject({
      kind: 'payment_failed',
      subscriptionId: 'SUB_1',
      customerId: 'CUS_1',
    });
  });

  it('derives a stable idempotency key from the payload', () => {
    // Paystack sends no reliable event id, so the key is built from the event
    // name and reference — the same delivery retried must produce the same key.
    const payload = {
      event: 'charge.success',
      data: { reference: 'ref_9', metadata: {} },
    };

    expect(paystack().parseEvent(payload).externalId).toBe(
      'charge.success:ref_9',
    );
    expect(paystack().parseEvent(payload).externalId).toBe(
      paystack().parseEvent(payload).externalId,
    );
  });

  it('gives different deliveries different keys', () => {
    const a = paystack().parseEvent({
      event: 'charge.success',
      data: { reference: 'ref_1', metadata: {} },
    });
    const b = paystack().parseEvent({
      event: 'charge.success',
      data: { reference: 'ref_2', metadata: {} },
    });

    expect(a.externalId).not.toBe(b.externalId);
  });

  it('maps subscription.disable to a cancellation', () => {
    expect(
      paystack().parseEvent({
        event: 'subscription.disable',
        data: { subscription_code: 'SUB_1', metadata: {} },
      }).kind,
    ).toBe('subscription_cancelled');
  });

  it('ignores unknown event types', () => {
    expect(
      paystack().parseEvent({
        event: 'customeridentification.success',
        data: {},
      }).kind,
    ).toBe('ignored');
  });
});
