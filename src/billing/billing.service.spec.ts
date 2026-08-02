import { BillingProvider } from '../generated/prisma/enums';
import { BillingService } from './billing.service';
import type { BillingEvent } from './billing-provider';

const USER = '11111111-1111-4111-8111-111111111111';

/** Postgres unique violation, as Prisma surfaces it. */
class UniqueViolation extends Error {
  code = 'P2002';
}

function makeService(options: { seenEventIds?: string[] } = {}) {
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
    },
  };

  const config = { get: jest.fn(() => 'http://localhost:3000') };
  const adapter = { configured: true, cancelAtPeriodEnd: jest.fn() };

  const service = new BillingService(
    prisma as never,
    config as never,
    adapter as never,
    adapter as never,
  );

  return { service, prisma, upserts, updates };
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

  it('does nothing for an event with no userId', async () => {
    const { service, prisma } = makeService();

    await service.handleEvent(
      BillingProvider.stripe,
      event({ userId: undefined }),
    );

    expect(prisma.subscription.upsert).not.toHaveBeenCalled();
  });

  it('does nothing when the user no longer exists', async () => {
    const { service, prisma } = makeService();
    prisma.user.findUnique.mockResolvedValue(null);

    await service.handleEvent(BillingProvider.stripe, event());

    expect(prisma.subscription.upsert).not.toHaveBeenCalled();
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
