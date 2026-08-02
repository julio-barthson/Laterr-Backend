import { PlanTier } from '../generated/prisma/enums';

/**
 * The plan catalogue, and the only place a tier's price or entitlements live.
 *
 * Pure and free of Nest so the pricing arithmetic is testable without a
 * request. Processor-side identifiers are *not* here — those are per-deployment
 * secrets and come from the environment, keyed by the same tier.
 */

/** Tiers a user can actually buy. `trial` is the absence of a purchase. */
export const PURCHASABLE_TIERS = [
  PlanTier.individual,
  PlanTier.family,
  PlanTier.business,
] as const;

export type PurchasableTier = (typeof PURCHASABLE_TIERS)[number];

export interface PlanDefinition {
  tier: PurchasableTier;
  name: string;
  /** Minor units — cents, kobo. Integers only; float money is a bug waiting. */
  monthlyMinor: number;
  yearlyMinor: number;
  seats: number;
  blurb: string;
}

/**
 * Prices match the public pricing page exactly.
 *
 * `laterr/lib/marketing-content.ts` renders these numbers for SEO and is a
 * separate deployable, so the two cannot share a constant. They are a price
 * commitment to anyone reading the site — change them together, or the amount
 * charged stops matching the amount advertised.
 */
export const PLANS: Record<PurchasableTier, PlanDefinition> = {
  [PlanTier.individual]: {
    tier: PlanTier.individual,
    name: 'Individual',
    monthlyMinor: 899,
    yearlyMinor: 7999,
    seats: 1,
    blurb: 'Unlimited schedules, AI follow-ups, calendar sync.',
  },
  [PlanTier.family]: {
    tier: PlanTier.family,
    name: 'Family',
    monthlyMinor: 1499,
    yearlyMinor: 14900,
    seats: 4,
    blurb: 'Everything in Individual, for up to four people.',
  },
  [PlanTier.business]: {
    tier: PlanTier.business,
    name: 'Business',
    monthlyMinor: 2999,
    yearlyMinor: 29900,
    seats: 10,
    blurb: 'Workspaces, roles, and team availability.',
  },
};

export type BillingInterval = 'monthly' | 'yearly';

export function isPurchasableTier(value: string): value is PurchasableTier {
  return (PURCHASABLE_TIERS as readonly string[]).includes(value);
}

export function priceMinor(
  tier: PurchasableTier,
  interval: BillingInterval,
): number {
  const plan = PLANS[tier];

  return interval === 'yearly' ? plan.yearlyMinor : plan.monthlyMinor;
}

/**
 * Environment variable holding a processor's price identifier for a tier.
 *
 * Derived rather than listed so adding a tier cannot silently miss one — e.g.
 * STRIPE_PRICE_INDIVIDUAL_MONTHLY, PAYSTACK_PLAN_FAMILY_YEARLY.
 */
export function priceEnvKey(
  provider: 'stripe' | 'paystack',
  tier: PurchasableTier,
  interval: BillingInterval,
): string {
  const prefix = provider === 'stripe' ? 'STRIPE_PRICE' : 'PAYSTACK_PLAN';

  return `${prefix}_${tier.toUpperCase()}_${interval.toUpperCase()}`;
}

/** Seats granted by a tier, for workspace limits. */
export function seatsFor(tier: PlanTier): number {
  if (tier === PlanTier.trial) return 1;
  if (tier === PlanTier.enterprise) return 100;

  return PLANS[tier]?.seats ?? 1;
}
