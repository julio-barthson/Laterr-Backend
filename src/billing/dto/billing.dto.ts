import { IsEnum, IsIn } from 'class-validator';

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
