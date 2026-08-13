import { SubscriptionSweeperService } from './subscription-sweeper.service';

const NOW = new Date('2026-09-15T12:00:00Z');

function makeSweeper(
  affected: Array<{ userId: string; plan: string; renewsAt: Date | null }> = [],
  enabled = true,
) {
  const findMany = jest.fn().mockResolvedValue(affected);
  const updateMany = jest.fn().mockResolvedValue({ count: affected.length });

  const prisma = { subscription: { findMany, updateMany } };
  const config = { get: jest.fn(() => enabled) };

  const billingMail = {
    sendExpired: jest.fn().mockResolvedValue(undefined),
    sendRenewalReminder: jest.fn().mockResolvedValue(true),
  };

  return {
    sweeper: new SubscriptionSweeperService(
      prisma as never,
      config as never,
      billingMail as never,
    ),
    findMany,
    updateMany,
    billingMail,
  };
}

/**
 * Nth-call arguments of a mock, typed.
 *
 * `mock.calls` is `any[][]`, which trips no-unsafe-member-access on every
 * assertion below. One cast here beats one per expectation.
 */
function callArg<T>(mock: jest.Mock, call = 0): T {
  return (mock.mock.calls[call] as unknown[])[0] as T;
}

interface PrismaWrite {
  where: Record<string, unknown>;
  data: Record<string, unknown>;
}

const row = (
  overrides: Partial<{
    userId: string;
    plan: string;
    renewsAt: Date | null;
  }> = {},
) => ({
  userId: 'user-1',
  plan: 'business',
  renewsAt: new Date('2026-09-01T00:00:00Z'),
  ...overrides,
});

describe('expireDue — selection', () => {
  it('matches only cancelled rows whose period has ended', async () => {
    const { sweeper, findMany } = makeSweeper([row()]);

    await sweeper.expireDue(NOW);

    // A row with no recorded period end is measured from updatedAt — the
    // moment it was cancelled — rather than counted as due immediately. It
    // used to be the latter, which meant one upstream field change at Stripe
    // expired every cancelling customer on the next sweep.
    const graceCutoff = new Date(NOW.getTime() - 31 * 24 * 60 * 60 * 1000);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          cancelAtPeriodEnd: true,
          OR: [
            { renewsAt: { lte: NOW } },
            { renewsAt: null, updatedAt: { lte: graceCutoff } },
          ],
        },
      }),
    );
  });

  it('does nothing when nothing is due', async () => {
    const { sweeper, updateMany } = makeSweeper([]);

    await expect(sweeper.expireDue(NOW)).resolves.toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe('expireDue — what it writes', () => {
  it('drops the plan to trial and releases the seats', async () => {
    const { sweeper, updateMany } = makeSweeper([row()]);

    await sweeper.expireDue(NOW);

    expect(callArg<PrismaWrite>(updateMany).data).toMatchObject({
      plan: 'trial',
      status: 'canceled',
      seats: 1,
      providerSubscriptionId: null,
      renewsAt: null,
    });
  });

  it('clears cancelAtPeriodEnd, so a second run is a no-op', async () => {
    // This is the idempotency: the filter requires cancelAtPeriodEnd, and the
    // write clears it, so a swept row can never match again.
    const { sweeper, findMany, updateMany } = makeSweeper([row()]);

    await sweeper.expireDue(NOW);

    const write = callArg<PrismaWrite>(updateMany);

    expect(write.where.cancelAtPeriodEnd).toBe(true);
    expect(write.data.cancelAtPeriodEnd).toBe(false);

    // …and it must target exactly the rows that were selected, or the log and
    // the write would describe different sets.
    const read = callArg<PrismaWrite>(findMany);
    expect(write.where).toEqual(read.where);
  });

  it('keeps the customer id so resubscribing reuses the payment profile', async () => {
    const { sweeper, updateMany } = makeSweeper([row()]);

    await sweeper.expireDue(NOW);

    expect(callArg<PrismaWrite>(updateMany).data).not.toHaveProperty(
      'providerCustomerId',
    );
  });

  it('reports how many were expired', async () => {
    const { sweeper } = makeSweeper([
      row({ userId: 'a' }),
      row({ userId: 'b' }),
    ]);

    await expect(sweeper.expireDue(NOW)).resolves.toBe(2);
  });

  it('expires a cancelled row with no renewsAt rather than leaving it free', async () => {
    // Should not happen, but the alternative is a paid tier held forever.
    const { sweeper, updateMany } = makeSweeper([row({ renewsAt: null })]);

    await expect(sweeper.expireDue(NOW)).resolves.toBe(1);
    expect(updateMany).toHaveBeenCalled();
  });
});

describe('sweep', () => {
  it('does nothing when disabled', async () => {
    const { sweeper, findMany } = makeSweeper([row()], false);

    await sweeper.sweep();

    expect(findMany).not.toHaveBeenCalled();
  });

  it('swallows a failure rather than throwing out of the cron handler', async () => {
    // An unhandled rejection here would be a process-level warning; the next
    // sweep is an hour away regardless.
    const { sweeper, findMany } = makeSweeper([row()]);
    findMany.mockRejectedValue(new Error('database is down'));

    await expect(sweeper.sweep()).resolves.toBeUndefined();
  });

  it('runs the expiry when enabled', async () => {
    const { sweeper, updateMany } = makeSweeper([row()]);

    await sweeper.sweep();

    expect(updateMany).toHaveBeenCalled();
  });
});
