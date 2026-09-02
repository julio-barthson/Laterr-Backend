import { BillingProvider } from '../generated/prisma/enums';
import { BillingService } from './billing.service';
import type { BillingEvent } from './billing-provider';

const USER = '11111111-1111-4111-8111-111111111111';

/** Postgres unique violation, as Prisma surfaces it. */
class UniqueViolation extends Error {
  code = 'P2002';
}

function makeService(
  options: {
    seenEventIds?: string[];
    /** What the processor reports when asked about a returning checkout. */
    verifyReturn?: BillingEvent | null;
  } = {},
) {
  const seen = new Set(options.seenEventIds ?? []);
  const upserts: Array<Record<string, unknown>> = [];
  const updates: Array<Record<string, unknown>> = [];

  const prisma = {
    webhookEvent: {
      create: jest.fn(
        ({ data }: { data: { provider: string; externalId: string } }) => {
          // Mirrors the composite unique on [provider, externalId] — the same
          // id from two processors is not a collision.
          const key = `${data.provider}:${data.externalId}`;

          if (seen.has(key)) {
            return Promise.reject(new UniqueViolation('duplicate'));
          }

          seen.add(key);
          return Promise.resolve({ id: 'we-1' });
        },
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: USER }),
    },
    subscription: {
      upsert: jest.fn(({ update }: { update: Record<string, unknown> }) => {
        upserts.push(update);
        return Promise.resolve({ id: 'sub-1' });
      }),
      updateMany: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        updates.push(data);
        return Promise.resolve({ count: 1 });
      }),
      findUnique: jest.fn().mockResolvedValue(null),
      // The fallback attribution path, for events whose metadata carries no
      // userId. Null by default: most cases go through metadata.
      findFirst: jest.fn().mockResolvedValue(null),
    },
  };

  const config = { get: jest.fn(() => 'http://localhost:3000') };
  const adapter = {
    configured: true,
    cancelAtPeriodEnd: jest.fn(),
    verifyReturn: jest
      .fn()
      .mockResolvedValue(
        options.verifyReturn === undefined ? null : options.verifyReturn,
      ),
  };

  // Email is a side effect of these transitions, not part of what they assert.
  // A stub keeps the existing cases focused on the state machine; the sends
  // themselves are covered by their own spec.
  const billingMail = {
    sendActivated: jest.fn().mockResolvedValue(undefined),
    sendPaymentFailed: jest.fn().mockResolvedValue(undefined),
    sendCancelled: jest.fn().mockResolvedValue(undefined),
    sendExpired: jest.fn().mockResolvedValue(undefined),
    sendRenewalReminder: jest.fn().mockResolvedValue(true),
  };

  const service = new BillingService(
    prisma as never,
    config as never,
    adapter as never,
    adapter as never,
    billingMail as never,
  );

  return { service, prisma, upserts, updates, billingMail, adapter };
}

function event(overrides: Partial<BillingEvent> = {}): BillingEvent {
  return {
    externalId: 'evt_1',
    rawType: 'checkout.session.completed',
    kind: 'subscription_active',
    userId: USER,
    plan: 'individual',
    subscriptionId: 'sub_ext',
    customerId: 'cus_ext',
    ...overrides,
  };
}

describe('handleEvent — idempotency', () => {
  it('handles a delivery the first time', async () => {
    const { service } = makeService();

    await expect(
      service.handleEvent(BillingProvider.stripe, event()),
    ).resolves.toEqual({ handled: true });
  });

  it('ignores the same delivery replayed', async () => {
    // Both processors retry, so this is what stops a second month of access.
    const { service, prisma } = makeService();

    await service.handleEvent(BillingProvider.stripe, event());
    const second = await service.handleEvent(BillingProvider.stripe, event());

    expect(second).toEqual({ handled: false });
    expect(prisma.subscription.upsert).toHaveBeenCalledTimes(1);
  });

  it('does not confuse the same id across two processors', async () => {
    const { service } = makeService();

    await service.handleEvent(BillingProvider.stripe, event());

    await expect(
      service.handleEvent(BillingProvider.paystack, event()),
    ).resolves.toEqual({ handled: true });
  });

  it('rejects a payload carrying no event id', async () => {
    const { service } = makeService();

    await expect(
      service.handleEvent(BillingProvider.stripe, event({ externalId: '' })),
    ).rejects.toThrow(/no event id/i);
  });

  it('records the failure when handling throws, for later replay', async () => {
    const { service, prisma } = makeService();
    prisma.subscription.upsert.mockRejectedValueOnce(new Error('db exploded'));

    await expect(
      service.handleEvent(BillingProvider.stripe, event()),
    ).rejects.toThrow('db exploded');

    const calls = prisma.webhookEvent.updateMany.mock.calls as unknown[][];
    const recorded = calls.at(-1)?.[0] as { data: { error: string | null } };

    expect(recorded.data.error).toBe('db exploded');
  });
});

describe('handleEvent — plan transitions', () => {
  it('activates with the plan, seats and processor ids', async () => {
    const { service, upserts } = makeService();

    await service.handleEvent(
      BillingProvider.stripe,
      event({ plan: 'family' }),
    );

    expect(upserts[0]).toMatchObject({
      plan: 'family',
      status: 'active',
      // Matches the four seats the public pricing page advertises.
      seats: 4,
      provider: 'stripe',
      providerSubscriptionId: 'sub_ext',
      providerCustomerId: 'cus_ext',
      cancelAtPeriodEnd: false,
    });
  });

  it('clears cancelAtPeriodEnd when a cancelled customer resubscribes', async () => {
    // Otherwise the period-end sweep would drop a paying customer to trial.
    const { service, upserts } = makeService();

    await service.handleEvent(BillingProvider.stripe, event());

    expect(upserts[0].cancelAtPeriodEnd).toBe(false);
  });

  it('records the end date on cancellation and nothing else', async () => {
    const { service, updates } = makeService();

    const renewsAt = new Date('2026-12-01T00:00:00Z');

    await service.handleEvent(
      BillingProvider.stripe,
      event({
        externalId: 'evt_2',
        kind: 'subscription_cancelled',
        renewsAt,
      }),
    );

    expect(updates[0]).toMatchObject({ cancelAtPeriodEnd: true, renewsAt });

    // Downgrading now would take away time already paid for.
    expect(updates[0]).not.toHaveProperty('plan');

    // And neither may the status: PlanAccessService gates Teams and Roles on
    // it, so writing `canceled` here would revoke paid features the moment
    // someone cancelled. SubscriptionSweeperService flips both at renewsAt.
    expect(updates[0]).not.toHaveProperty('status');
  });

  it('marks past_due on a failed payment rather than downgrading', async () => {
    // Processors retry a failed charge for days; an expired card is not a
    // cancellation.
    const { service, updates } = makeService();

    await service.handleEvent(
      BillingProvider.stripe,
      event({ externalId: 'evt_3', kind: 'payment_failed' }),
    );

    expect(updates[0]).toEqual({ status: 'past_due' });
  });

  it('defaults to the individual tier when the plan is missing', async () => {
    const { service, upserts } = makeService();

    await service.handleEvent(
      BillingProvider.stripe,
      event({ plan: undefined }),
    );

    expect(upserts[0]).toMatchObject({ plan: 'individual', seats: 1 });
  });

  it('does nothing for an event that cannot be attributed to anyone', async () => {
    const { service, prisma } = makeService();

    await service.handleEvent(
      BillingProvider.stripe,
      event({
        userId: undefined,
        subscriptionId: undefined,
        customerId: undefined,
      }),
    );

    expect(prisma.subscription.upsert).not.toHaveBeenCalled();
  });

  it('does nothing when the user no longer exists', async () => {
    const { service, prisma } = makeService();
    prisma.user.findUnique.mockResolvedValue(null);

    await service.handleEvent(BillingProvider.stripe, event());

    expect(prisma.subscription.upsert).not.toHaveBeenCalled();
  });

  it('falls back to the stored subscription id when metadata has no userId', async () => {
    // Invoices inherit neither subscription metadata nor client_reference_id on
    // either processor, so payment_failed always arrives this way. Without the
    // fallback it was dropped and past_due was never set.
    const { service, prisma } = makeService();
    prisma.subscription.findFirst.mockResolvedValue({ userId: USER });
    prisma.subscription.findUnique.mockResolvedValue({ plan: 'individual' });

    await service.handleEvent(
      BillingProvider.stripe,
      event({ kind: 'payment_failed', userId: undefined }),
    );

    expect(prisma.subscription.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          provider: BillingProvider.stripe,
          providerSubscriptionId: 'sub_ext',
        },
      }),
    );
    expect(prisma.subscription.updateMany).toHaveBeenCalled();
  });

  it('never attributes an event across processors', async () => {
    // The two id spaces are unrelated; an unscoped match would set someone
    // else's subscription past due.
    const { service, prisma } = makeService();

    await service.handleEvent(
      BillingProvider.paystack,
      event({ kind: 'payment_failed', userId: undefined }),
    );

    expect(prisma.subscription.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          provider: BillingProvider.paystack,
          providerSubscriptionId: 'sub_ext',
        },
      }),
    );
  });

  it('records an ignored event without touching the subscription', async () => {
    // Still written to webhook_events, so the audit trail is complete.
    const { service, prisma } = makeService();

    await service.handleEvent(
      BillingProvider.stripe,
      event({ externalId: 'evt_4', kind: 'ignored' }),
    );

    expect(prisma.webhookEvent.create).toHaveBeenCalled();
    expect(prisma.subscription.upsert).not.toHaveBeenCalled();
  });
});

describe('cancelOwn', () => {
  it('refuses when there is no active subscription', async () => {
    const { service } = makeService();

    await expect(service.cancelOwn(USER)).rejects.toThrow(/no active/i);
  });

  it('asks the processor to cancel and leaves state to the webhook', async () => {
    // Writing locally too would race the incoming hook and sometimes win with
    // stale data.
    const { service, prisma, updates } = makeService();

    prisma.subscription.findUnique.mockResolvedValue({
      provider: 'stripe',
      providerSubscriptionId: 'sub_ext',
    });

    await expect(service.cancelOwn(USER)).resolves.toEqual({ ok: true });
    expect(updates).toHaveLength(0);
  });
});

/**
 * Both processors re-send the same event kind for routine updates, so the
 * emails have to key off a state transition rather than the event arriving.
 * Getting this wrong is not a cosmetic bug: it mails a customer four or five
 * times about one expired card.
 */
describe('billing emails fire on transitions, not on every webhook', () => {
  it('confirms a first subscription', async () => {
    const { service, billingMail } = makeService();

    await service.handleEvent(BillingProvider.stripe, event());

    expect(billingMail.sendActivated).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when an active subscription is merely updated', async () => {
    const { service, prisma, billingMail } = makeService();

    // Already active on the same plan — a renewal pushing renewsAt forward
    // arrives as this exact event kind.
    prisma.subscription.findUnique = jest
      .fn()
      .mockResolvedValue({ plan: 'individual', status: 'active' });

    await service.handleEvent(BillingProvider.stripe, event());

    expect(billingMail.sendActivated).not.toHaveBeenCalled();
  });

  it('confirms again when the plan actually changes', async () => {
    const { service, prisma, billingMail } = makeService();

    prisma.subscription.findUnique = jest
      .fn()
      .mockResolvedValue({ plan: 'individual', status: 'active' });

    await service.handleEvent(
      BillingProvider.stripe,
      event({ plan: 'business' }),
    );

    expect(billingMail.sendActivated).toHaveBeenCalledTimes(1);
  });

  it('confirms again when reactivating from past_due', async () => {
    const { service, prisma, billingMail } = makeService();

    prisma.subscription.findUnique = jest
      .fn()
      .mockResolvedValue({ plan: 'individual', status: 'past_due' });

    await service.handleEvent(BillingProvider.stripe, event());

    expect(billingMail.sendActivated).toHaveBeenCalledTimes(1);
  });

  it('sends one payment-failure notice however many retries fire', async () => {
    const { service, prisma, billingMail } = makeService();

    prisma.subscription.findUnique = jest.fn().mockResolvedValue({
      plan: 'individual',
    });

    // First failure: the row was not past_due, so the guarded update matches.
    prisma.subscription.updateMany = jest
      .fn()
      .mockResolvedValue({ count: 1 }) as never;

    await service.handleEvent(
      BillingProvider.stripe,
      event({ externalId: 'evt_fail_1', kind: 'payment_failed' }),
    );

    // Every retry after that: already past_due, so nothing matches.
    prisma.subscription.updateMany = jest
      .fn()
      .mockResolvedValue({ count: 0 }) as never;

    for (const id of ['evt_fail_2', 'evt_fail_3', 'evt_fail_4']) {
      await service.handleEvent(
        BillingProvider.stripe,
        event({ externalId: id, kind: 'payment_failed' }),
      );
    }

    expect(billingMail.sendPaymentFailed).toHaveBeenCalledTimes(1);
  });

  it('acknowledges a cancellation once', async () => {
    const { service, prisma, billingMail } = makeService();

    prisma.subscription.findUnique = jest
      .fn()
      .mockResolvedValue({ plan: 'business', renewsAt: new Date() });
    prisma.subscription.updateMany = jest
      .fn()
      .mockResolvedValue({ count: 1 }) as never;

    await service.handleEvent(
      BillingProvider.stripe,
      event({ externalId: 'evt_cancel_1', kind: 'subscription_cancelled' }),
    );

    prisma.subscription.updateMany = jest
      .fn()
      .mockResolvedValue({ count: 0 }) as never;

    await service.handleEvent(
      BillingProvider.stripe,
      event({ externalId: 'evt_cancel_2', kind: 'subscription_cancelled' }),
    );

    expect(billingMail.sendCancelled).toHaveBeenCalledTimes(1);
  });
});

describe('verifyReturn — settling a checkout on the way back', () => {
  it('activates without waiting for a webhook', async () => {
    // The whole point: nothing can reach a local API, so the webhook that
    // normally grants the plan never arrives and the upgrade looks inert.
    const { service, prisma } = makeService({
      verifyReturn: event({ externalId: 'charge.success:ref_1' }),
    });

    await expect(
      service.verifyReturn({
        userId: USER,
        provider: BillingProvider.paystack,
        reference: 'ref_1',
      }),
    ).resolves.toEqual({ activated: true });

    expect(prisma.subscription.upsert).toHaveBeenCalledTimes(1);
  });

  it('reports an unpaid checkout as not activated rather than failing', async () => {
    // A bank transfer that has not settled is the ordinary case, not an error:
    // the page keeps polling on this answer.
    const { service, prisma } = makeService({ verifyReturn: null });

    await expect(
      service.verifyReturn({
        userId: USER,
        provider: BillingProvider.paystack,
        reference: 'ref_pending',
      }),
    ).resolves.toEqual({ activated: false });

    expect(prisma.subscription.upsert).not.toHaveBeenCalled();
  });

  it('does not grant a second period when the webhook lands too', async () => {
    // Paystack's verify path builds the same externalId `charge.success:<ref>`
    // that parseEvent builds, so the race resolves through the unique index.
    const settled = event({ externalId: 'charge.success:ref_2' });
    const { service, prisma } = makeService({ verifyReturn: settled });

    await service.verifyReturn({
      userId: USER,
      provider: BillingProvider.paystack,
      reference: 'ref_2',
    });

    await expect(
      service.handleEvent(BillingProvider.paystack, settled),
    ).resolves.toEqual({ handled: false });

    expect(prisma.subscription.upsert).toHaveBeenCalledTimes(1);
  });

  it('refuses a reference belonging to somebody else', async () => {
    const { service, prisma } = makeService({
      verifyReturn: event({ userId: 'somebody-else' }),
    });

    await expect(
      service.verifyReturn({
        userId: USER,
        provider: BillingProvider.stripe,
        reference: 'cs_someone_else',
      }),
    ).rejects.toThrow(/another account/);

    expect(prisma.subscription.upsert).not.toHaveBeenCalled();
  });

  it('attributes a checkout the processor returned no metadata for', async () => {
    // First purchase, no metadata echoed back: there is no subscription row to
    // match on yet, so the caller's own id is the only thing left to use.
    const { service, upserts } = makeService({
      verifyReturn: event({ userId: undefined, plan: 'business' }),
    });

    await service.verifyReturn({
      userId: USER,
      provider: BillingProvider.stripe,
      reference: 'cs_no_metadata',
    });

    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({ plan: 'business' });
  });

  it('refuses when the processor is not configured', async () => {
    const { service, adapter } = makeService();

    adapter.configured = false;

    await expect(
      service.verifyReturn({
        userId: USER,
        provider: BillingProvider.stripe,
        reference: 'cs_1',
      }),
    ).rejects.toThrow(/not configured/);
  });
});

describe('activate — preserving processor ids', () => {
  it('does not erase a stored subscription code with an event that has none', async () => {
    // A Paystack transaction verifies as successful before its subscription
    // exists, so the return path produces an activation with no code. Nulling
    // would strand a customer with no way to cancel their own plan.
    const { service, upserts } = makeService();

    await service.handleEvent(
      BillingProvider.paystack,
      event({ subscriptionId: undefined, customerId: undefined }),
    );

    expect(upserts).toHaveLength(1);
    expect(upserts[0]).not.toHaveProperty('providerSubscriptionId');
    expect(upserts[0]).not.toHaveProperty('providerCustomerId');
  });

  it('still writes the ids when the event carries them', async () => {
    const { service, upserts } = makeService();

    await service.handleEvent(BillingProvider.stripe, event());

    expect(upserts[0]).toMatchObject({
      providerSubscriptionId: 'sub_ext',
      providerCustomerId: 'cus_ext',
    });
  });
});
