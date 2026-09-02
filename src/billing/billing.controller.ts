import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';

import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { BillingProvider } from '../generated/prisma/enums';
import { BillingService } from './billing.service';
import { CreateCheckoutDto, VerifyReturnDto } from './dto/billing.dto';

@Controller('billing')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  /** Plans and which processors are usable, for the pricing page. */
  @Public()
  @Get('catalogue')
  catalogue() {
    return this.billing.catalogue();
  }

  @Post('checkout')
  createCheckout(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateCheckoutDto,
  ) {
    return this.billing.createCheckout({
      userId: user.id,
      email: user.email,
      provider: dto.provider,
      tier: dto.tier,
      interval: dto.interval,
    });
  }

  /**
   * Settle a checkout on return, without waiting for the webhook.
   *
   * Authenticated and rate limited by the default guard: it makes an outbound
   * call to the processor per request, so it is not somewhere to allow a flood.
   */
  @Post('verify')
  verify(@CurrentUser() user: AuthenticatedUser, @Body() dto: VerifyReturnDto) {
    return this.billing.verifyReturn({
      userId: user.id,
      provider: dto.provider,
      reference: dto.reference,
    });
  }

  @Post('cancel')
  cancel(@CurrentUser() user: AuthenticatedUser) {
    return this.billing.cancelOwn(user.id);
  }

  /**
   * Stripe deliveries.
   *
   * Public because it is called by Stripe, not the app — the signature is the
   * authentication, and it is checked before anything else happens. Throttling
   * is skipped deliberately: a burst of retries after an outage is exactly when
   * these must get through, and an unsigned request is rejected anyway.
   */
  @Public()
  @SkipThrottle()
  @Post('webhooks/stripe')
  @HttpCode(HttpStatus.OK)
  stripeWebhook(
    @Req() request: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature: string | undefined,
  ) {
    return this.handleWebhook(BillingProvider.stripe, request, signature);
  }

  @Public()
  @SkipThrottle()
  @Post('webhooks/paystack')
  @HttpCode(HttpStatus.OK)
  paystackWebhook(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-paystack-signature') signature: string | undefined,
  ) {
    return this.handleWebhook(BillingProvider.paystack, request, signature);
  }

  private async handleWebhook(
    provider: BillingProvider,
    request: RawBodyRequest<Request>,
    signature: string | undefined,
  ) {
    const raw = request.rawBody;

    if (!raw) {
      // Means `rawBody: true` is missing from the bootstrap. Worth being loud:
      // silently failing every signature would look like an attack.
      throw new BadRequestException('Raw request body was not captured');
    }

    const adapter = this.billing.adapter(provider);

    if (!adapter.verifySignature(raw, signature)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    // Parsed only after the signature passes, so unverified bytes are never
    // interpreted as anything.
    const event = adapter.parseEvent(JSON.parse(raw.toString('utf8')));

    return this.billing.handleEvent(provider, event);
  }
}
