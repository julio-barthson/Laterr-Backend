import { Controller, Get } from '@nestjs/common';

import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { SubscriptionsService } from './subscriptions.service';

@Controller('subscriptions')
export class SubscriptionsController {
  constructor(private readonly subscriptions: SubscriptionsService) {}

  @Get('me')
  findOwn(@CurrentUser() user: AuthenticatedUser) {
    return this.subscriptions.findOwn(user.id);
  }

  /** Drives the paywall modal: plan, schedules used, and what remains. */
  @Get('quota')
  quota(@CurrentUser() user: AuthenticatedUser) {
    return this.subscriptions.scheduleQuota(user.id);
  }
}
