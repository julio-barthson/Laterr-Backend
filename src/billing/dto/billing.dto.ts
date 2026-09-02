import { IsEnum, IsIn, IsString, Length, Matches } from 'class-validator';

import { BillingProvider } from '../../generated/prisma/enums';
import { PURCHASABLE_TIERS, type PurchasableTier } from '../plans';

export class CreateCheckoutDto {
  @IsEnum(BillingProvider)
  provider!: BillingProvider;

  /**
   * The tier, not a price. A caller who could name a processor price id could
   * pay for the cheapest plan and be granted the dearest — the mapping from
   * tier to price lives on the server.
   */
  @IsIn(PURCHASABLE_TIERS)
  tier!: PurchasableTier;

  @IsIn(['monthly', 'yearly'])
  interval!: 'monthly' | 'yearly';
}

export class VerifyReturnDto {
  @IsEnum(BillingProvider)
  provider!: BillingProvider;

  /**
   * The processor's own handle on the checkout, read off the return URL: a
   * Paystack transaction reference, a Stripe `cs_…` session id.
   *
   * Constrained to the character set both processors actually use. It is
   * interpolated into an outbound URL path, so anything looser would let a
   * caller shape which endpoint the server calls — the encode at the call site
   * is the real defence, and this is the second one.
   */
  @IsString()
  @Length(1, 128)
  @Matches(/^[A-Za-z0-9_.-]+$/, {
    message: 'reference contains characters no processor issues',
  })
  reference!: string;
}
