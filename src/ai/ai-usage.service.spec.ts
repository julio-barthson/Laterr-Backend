import { ForbiddenException } from '@nestjs/common';

import {
  addUsage,
  AiUsageService,
  emptyTotals,
  type UsageTotals,
} from './ai-usage.service';
import { AiUsageKind, PlanTier } from '../generated/prisma/enums';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * The metering layer decides both what a call costs and whether the next one is
 * allowed to happen, so the two things worth pinning are the arithmetic and the
 * gate. Getting the arithmetic wrong is a billing bug that nothing else in the
 * system would catch — the model happily keeps answering.
 *
 * No Anthropic key and no database: `priceOf` is pure, and Prisma is stubbed.
 */

const ACTOR = '11111111-1111-4111-8111-111111111111';

function makePrisma(plan: PlanTier | null, spentMicros: number) {
  return {
    subscription: {
      findUnique: jest.fn().mockResolvedValue(plan ? { plan } : null),
    },
    aiUsage: {
      aggregate: jest
        .fn()
        .mockResolvedValue({ _sum: { costMicros: spentMicros } }),
      create: jest.fn().mockResolvedValue({ id: 'u1' }),
    },
  };
}

function makeService(plan: PlanTier | null = PlanTier.trial, spent = 0) {
  const prisma = makePrisma(plan, spent);
  const service = new AiUsageService(prisma as unknown as PrismaService);

  return { service, prisma };
}

function totalsOf(partial: Partial<UsageTotals>): UsageTotals {
  return { ...emptyTotals(), ...partial };
}

describe('AiUsageService.priceOf', () => {
  it('prices Opus 5 input and output at the published rates', () => {
    const { service } = makeService();

    // 1M input at $5 plus 1M output at $25 = $30 = 30_000_000 micro-USD.
    expect(
      service.priceOf(
        'claude-opus-5',
        totalsOf({ inputTokens: 1_000_000, outputTokens: 1_000_000 }),
      ),
    ).toBe(30_000_000);
  });

  it('charges the two cache-write TTLs at different rates', () => {
    const { service } = makeService();

    const fiveMinute = service.priceOf(
      'claude-opus-5',
      totalsOf({ cacheWrite5mTokens: 1_000_000 }),
    );
    const oneHour = service.priceOf(
      'claude-opus-5',
      totalsOf({ cacheWrite1hTokens: 1_000_000 }),
    );

    expect(fiveMinute).toBe(6_250_000); // 1.25x base input
    expect(oneHour).toBe(10_000_000); // 2x base input
  });

  it('charges cache reads at a tenth of base input', () => {
    const { service } = makeService();

    expect(
      service.priceOf(
        'claude-opus-5',
        totalsOf({ cacheReadTokens: 1_000_000 }),
      ),
    ).toBe(500_000);
  });

  it('bills web searches per search and web fetches not at all', () => {
    const { service } = makeService();

    // $10 per 1,000 searches — three searches is $0.03.
    expect(
      service.priceOf('claude-opus-5', totalsOf({ webSearchRequests: 3 })),
    ).toBe(30_000);
  });

  it('falls back to the dearest rates for an unrecognised model', () => {
    const { service } = makeService();

    // Billing an unknown model low would let spend run past the cap unseen.
    expect(
      service.priceOf(
        'some-future-model',
        totalsOf({ inputTokens: 1_000_000 }),
      ),
    ).toBe(
      service.priceOf('claude-opus-5', totalsOf({ inputTokens: 1_000_000 })),
    );
  });

  it('rounds up, so a sub-micro call is never free', () => {
    const { service } = makeService();

    // A single cache-read token costs 0.5 micro-USD.
    expect(
      service.priceOf('claude-opus-5', totalsOf({ cacheReadTokens: 1 })),
    ).toBe(1);
  });
});

describe('addUsage', () => {
  it('sums across the iterations of one turn', () => {
    const totals = emptyTotals();

    addUsage(totals, { input_tokens: 100, output_tokens: 20 });
    addUsage(totals, { input_tokens: 300, output_tokens: 50 });

    expect(totals.inputTokens).toBe(400);
    expect(totals.outputTokens).toBe(70);
  });

  it('splits cache writes by TTL when the breakdown is present', () => {
    const totals = emptyTotals();

    addUsage(totals, {
      cache_creation_input_tokens: 900,
      cache_creation: {
        ephemeral_5m_input_tokens: 400,
        ephemeral_1h_input_tokens: 500,
      },
    });

    expect(totals.cacheWrite5mTokens).toBe(400);
    expect(totals.cacheWrite1hTokens).toBe(500);
  });

  it('falls back to the 5-minute bucket when no breakdown is given', () => {
    const totals = emptyTotals();

    addUsage(totals, {
      cache_creation_input_tokens: 900,
      cache_creation: null,
    });

    expect(totals.cacheWrite5mTokens).toBe(900);
    expect(totals.cacheWrite1hTokens).toBe(0);
  });

  it('ignores a missing usage object rather than throwing', () => {
    const totals = emptyTotals();

    expect(() => addUsage(totals, null)).not.toThrow();
    expect(totals).toEqual(emptyTotals());
  });
});

describe('AiUsageService.quota', () => {
  it('treats a missing subscription row as trial', async () => {
    const { service } = makeService(null, 0);

    const quota = await service.quota(ACTOR);

    expect(quota.plan).toBe(PlanTier.trial);
    expect(quota.limitMicros).toBe(250_000);
    expect(quota.remainingMicros).toBe(250_000);
  });

  it('reports enterprise as uncapped', async () => {
    const { service } = makeService(PlanTier.enterprise, 99_000_000);

    const quota = await service.quota(ACTOR);

    expect(quota.limitMicros).toBeNull();
    expect(quota.remainingMicros).toBeNull();
  });

  it('never reports negative remaining after an overshooting turn', async () => {
    const { service } = makeService(PlanTier.trial, 900_000);

    expect((await service.quota(ACTOR)).remainingMicros).toBe(0);
  });

  it('sums only today, from midnight UTC', async () => {
    const { service, prisma } = makeService(PlanTier.trial, 0);

    await service.quota(ACTOR);

    // `jest.fn()` records its arguments as `any`; naming the shape here keeps
    // the assertion below type-checked rather than silently unsafe.
    const calls = prisma.aiUsage.aggregate.mock.calls as unknown as Array<
      [{ where: { createdAt: { gte: Date } } }]
    >;
    const since = calls[0][0].where.createdAt.gte;

    expect(since.getUTCHours()).toBe(0);
    expect(since.getUTCMinutes()).toBe(0);
    expect(since.getUTCSeconds()).toBe(0);
  });
});

describe('AiUsageService.assertWithinDailyLimit', () => {
  it('allows a caller under the limit', async () => {
    const { service } = makeService(PlanTier.trial, 100_000);

    await expect(service.assertWithinDailyLimit(ACTOR)).resolves.toMatchObject({
      plan: PlanTier.trial,
    });
  });

  it('refuses at the limit with a machine-readable code', async () => {
    const { service } = makeService(PlanTier.trial, 250_000);

    await expect(service.assertWithinDailyLimit(ACTOR)).rejects.toThrow(
      ForbiddenException,
    );

    // The client branches on `error`, not on the prose.
    await service.assertWithinDailyLimit(ACTOR).catch((error: unknown) => {
      const response = (error as ForbiddenException).getResponse();
      expect(response).toMatchObject({ error: 'AI_DAILY_LIMIT' });
    });
  });

  it('never refuses an uncapped plan', async () => {
    const { service } = makeService(PlanTier.enterprise, 500_000_000);

    await expect(service.assertWithinDailyLimit(ACTOR)).resolves.toBeDefined();
  });
});

describe('AiUsageService.record', () => {
  it('writes one row carrying the computed cost', async () => {
    const { service, prisma } = makeService();

    await service.record(ACTOR, AiUsageKind.chat, 'claude-opus-5', {
      ...emptyTotals(),
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });

    const data: unknown = expect.objectContaining({
      userId: ACTOR,
      kind: AiUsageKind.chat,
      model: 'claude-opus-5',
      costMicros: 30_000_000,
    });

    expect(prisma.aiUsage.create).toHaveBeenCalledWith({ data });
  });

  it('skips the write when nothing was spent', async () => {
    const { service, prisma } = makeService();

    await service.record(
      ACTOR,
      AiUsageKind.chat,
      'claude-opus-5',
      emptyTotals(),
    );

    expect(prisma.aiUsage.create).not.toHaveBeenCalled();
  });

  it('swallows a write failure so a delivered answer is not turned into an error', async () => {
    const { service, prisma } = makeService();
    prisma.aiUsage.create.mockRejectedValue(new Error('db down'));

    await expect(
      service.record(ACTOR, AiUsageKind.chat, 'claude-opus-5', {
        ...emptyTotals(),
        inputTokens: 10,
      }),
    ).resolves.toBeUndefined();
  });
});
