import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { MailModule } from '../mail/mail.module';
import { BillingController } from './billing.controller';
import { BillingMailService } from './billing-mail.service';
import { BillingService } from './billing.service';
import { PaystackProvider } from './paystack.provider';
import { StripeProvider } from './stripe.provider';
import { SubscriptionSweeperService } from './subscription-sweeper.service';

@Module({
  imports: [ConfigModule, MailModule],
  controllers: [BillingController],
  providers: [
    BillingService,
    BillingMailService,
    StripeProvider,
    PaystackProvider,
    SubscriptionSweeperService,
  ],
  exports: [BillingService],
})
export class BillingModule {}
