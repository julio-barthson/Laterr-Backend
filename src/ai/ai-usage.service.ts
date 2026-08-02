import { ForbiddenException, Injectable, Logger } from '@nestjs/common';

import { AiUsageKind, PlanTier } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Micro-USD (1_000_000 = $1) charged per token, by billing category.
 *
 * The numbers are numerically identical to the published USD-per-million-token
 * prices, because $1/MTok is exactly 1 micro-USD per token. That is a
 * convenience, not a coincidence worth hiding: it means these can be copied
 * straight off the pricing page without a conversion step to get wrong.
 *
 * Cache writes bill at 1.25x base input for a 5-minute entry and 2x for a
 * 1-hour one; reads at 0.1x. Those multipliers are already applied here.
 */
interface ModelRates {
  input: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
  output: number;
}

const RATES: Record<string, ModelRates> = {
  'claude-opus-5': {
    input: 5,
    cacheWrite5m: 6.25,
    cacheWrite1h: 10,
    cacheRead: 0.5,
    output: 25,
  },
  'claude-opus-4-8': {
    input: 5,
    cacheWrite5m: 6.25,
    cacheWrite1h: 10,
    cacheRead: 0.5,
    output: 25,
  },
  'claude-sonnet-5': {
    input: 3,
    cacheWrite5m: 3.75,
    cacheWrite1h: 6,
    cacheRead: 0.3,
    output: 15,
  },
  'claude-haiku-4-5': {
    input: 1,
    cacheWrite5m: 1.25,
    cacheWrite1h: 2,
    cacheRead: 0.1,
    output: 5,
  },
};

/**
 * Billed to whatever `AI_MODEL` is set to when it is not in the table.
 *
 * Deliberately the most expensive tier rather than a mid-range guess: an
 * unknown model that is cheaper than this bills a user slightly early, while an
 * unknown model that is dearer would let spend run past the cap unnoticed. The
 * first is a support ticket, the second is a bill.
 */
const FALLBACK_RATES: ModelRates = RATES['claude-opus-5'];

/** $10 per 1,000 searches. Web fetch is free, so it has no line here. */
const WEB_SEARCH_MICROS = 10_000;

/**
 * Daily AI allowance per plan, in micro-USD. `null` means uncapped.
 *
 * Metering on cost rather than on messages or tokens is the whole point: one
 * chat turn can run 50 tool iterations with web searches attached, and another
 * can be a two-line answer. Only cost tracks the thing being protected, and it
 * absorbs the caching discount automatically — a user whose turns hit a warm
 * cache gets more of them for the same allowance, which is the correct
 * incentive.
 */
const DAILY_LIMITS: Record<PlanTier, number | null> = {
  trial: 250_000, // $0.25
  individual: 2_000_000, // $2.00
  family: 3_000_000, // $3.00
  business: 10_000_000, // $10.00
  enterprise: null,
};

export interface AiQuota {
  plan: PlanTier;
  /** Micro-USD spent since midnight UTC. */
  usedMicros: number;
  limitMicros: number | null;
  remainingMicros: number | null;
  /** When the window rolls over, so the UI can say "resets in 3h". */
  resetsAt: Date;
}

/** The subset of Anthropic's `usage` this needs, from either API surface. */
export interface TokenUsage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: {
    ephemeral_5m_input_tokens?: number | null;
    ephemeral_1h_input_tokens?: number | null;
  } | null;
  server_tool_use?: {
    web_search_requests?: number | null;
  } | null;
}

/** Accumulated usage across every model call in one logical operation. */
export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheWrite5mTokens: number;
  cacheWrite1hTokens: number;
  cacheReadTokens: number;
  webSearchRequests: number;
}

export function emptyTotals(): UsageTotals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheWrite5mTokens: 0,
    cacheWrite1hTokens: 0,
    cacheReadTokens: 0,
    webSearchRequests: 0,
  };
}

/**
 * Folds one API response's usage into a running total.
 *
 * A chat turn is many requests — the tool runner issues one per iteration, up
 * to `MAX_ITERATIONS` — and each reports only its own tokens, so the turn's
 * cost is the sum and nothing else.
 */
export function addUsage(totals: UsageTotals, usage: TokenUsage | null): void {
  if (!usage) {
    return;
  }

  totals.inputTokens += usage.input_tokens ?? 0;
  totals.outputTokens += usage.output_tokens ?? 0;
  totals.cacheReadTokens += usage.cache_read_input_tokens ?? 0;
  totals.webSearchRequests += usage.server_tool_use?.web_search_requests ?? 0;

  const breakdown = usage.cache_creation;

  if (breakdown) {
    totals.cacheWrite5mTokens += breakdown.ephemeral_5m_input_tokens ?? 0;
    totals.cacheWrite1hTokens += breakdown.ephemeral_1h_input_tokens ?? 0;
  } else {
    // Older/non-beta responses report only the total. Charging it at the
    // 5-minute rate under-bills a 1-hour write; the alternative over-bills
    // every ordinary one, and the beta surface — which is what `streamChat`,
    // the only caller that sets a 1-hour TTL, uses — always sends the
    // breakdown, so this branch never sees one in practice.
    totals.cacheWrite5mTokens += usage.cache_creation_input_tokens ?? 0;
  }
}

/** Midnight UTC after `at`. UTC so the window does not move with DST. */
function nextUtcMidnight(at: Date): Date {
  return new Date(
    Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1),
  );
}

function startOfUtcDay(at: Date): Date {
  return new Date(
    Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()),
  );
}

@Injectable()
export class AiUsageService {
  private readonly logger = new Logger(AiUsageService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** What one operation cost, in micro-USD, rounded up to the next micro. */
  priceOf(model: string, totals: UsageTotals): number {
    const rates = RATES[model] ?? FALLBACK_RATES;

    if (!RATES[model]) {
      this.logger.warn(
        `No pricing for model "${model}" — billing at Opus rates.`,
      );
    }

    return Math.ceil(
      totals.inputTokens * rates.input +
        totals.outputTokens * rates.output +
        totals.cacheWrite5mTokens * rates.cacheWrite5m +
        totals.cacheWrite1hTokens * rates.cacheWrite1h +
        totals.cacheReadTokens * rates.cacheRead +
        totals.webSearchRequests * WEB_SEARCH_MICROS,
    );
  }

  /** Today's spend against the plan's allowance. */
  async quota(actorId: string): Promise<AiQuota> {
    const now = new Date();

    const [subscription, aggregate] = await Promise.all([
      this.prisma.subscription.findUnique({
        where: { userId: actorId },
        select: { plan: true },
      }),
      this.prisma.aiUsage.aggregate({
        where: { userId: actorId, createdAt: { gte: startOfUtcDay(now) } },
        _sum: { costMicros: true },
      }),
    ]);

    // A missing subscription row is trial, matching SubscriptionsService.
    const plan = subscription?.plan ?? PlanTier.trial;
    const limitMicros = DAILY_LIMITS[plan];
    const usedMicros = aggregate._sum.costMicros ?? 0;

    return {
      plan,
      usedMicros,
      limitMicros,
      remainingMicros:
        limitMicros === null ? null : Math.max(0, limitMicros - usedMicros),
      resetsAt: nextUtcMidnight(now),
    };
  }

  /**
   * Throws 403 when the caller has spent their daily allowance.
   *
   * Checked before a request is issued, never during: a turn already in flight
   * is allowed to finish and is billed in full. That means a single expensive
   * turn can overshoot the cap — the alternative is killing a half-written
   * answer the user is watching stream in, which costs the same tokens and
   * delivers nothing. The overshoot is bounded by one turn and self-corrects,
   * because the next check sees the recorded spend.
   */
  async assertWithinDailyLimit(actorId: string): Promise<AiQuota> {
    const quota = await this.quota(actorId);

    if (quota.limitMicros !== null && quota.usedMicros >= quota.limitMicros) {
      throw new ForbiddenException({
        message:
          quota.plan === PlanTier.trial
            ? "You've used today's AI allowance on the free trial. Upgrade, or try again tomorrow."
            : "You've used today's AI allowance. It resets at midnight UTC.",
        error: 'AI_DAILY_LIMIT',
        quota,
      });
    }

    return quota;
  }

  /**
   * Writes one spend row.
   *
   * Never throws: this runs after the user's answer has already been delivered,
   * and a failed insert must not turn a successful turn into an error. A lost
   * row under-counts that user's day, which is the cheaper failure — it is
   * logged loudly so it does not stay invisible.
   */
  async record(
    actorId: string,
    kind: AiUsageKind,
    model: string,
    totals: UsageTotals,
  ): Promise<void> {
    // Nothing was spent — a request that failed before the model ran, say.
    if (
      totals.inputTokens === 0 &&
      totals.outputTokens === 0 &&
      totals.cacheReadTokens === 0 &&
      totals.cacheWrite5mTokens === 0 &&
      totals.cacheWrite1hTokens === 0
    ) {
      return;
    }

    try {
      await this.prisma.aiUsage.create({
        data: {
          userId: actorId,
          kind,
          model,
          inputTokens: totals.inputTokens,
          outputTokens: totals.outputTokens,
          cacheWrite5mTokens: totals.cacheWrite5mTokens,
          cacheWrite1hTokens: totals.cacheWrite1hTokens,
          cacheReadTokens: totals.cacheReadTokens,
          webSearchRequests: totals.webSearchRequests,
          costMicros: this.priceOf(model, totals),
        },
      });
    } catch (error) {
      this.logger.error(
        `Failed to record ${kind} usage for ${actorId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
