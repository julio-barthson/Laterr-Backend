import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { PaystackProvider } from './paystack.provider';
import { StripeProvider } from './stripe.provider';
import { SubscriptionSweeperService } from './subscription-sweeper.service';

@Module({
  imports: [ConfigModule],
  controllers: [BillingController],
  providers: [
    BillingService,
    StripeProvider,
    PaystackProvider,
    SubscriptionSweeperService,
  ],
  exports: [BillingService],
})
export class BillingModule {}
