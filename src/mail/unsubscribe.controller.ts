import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsString, MaxLength } from 'class-validator';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import type { AuthenticatedUser } from '../auth/auth.types';
import { UnsubscribeService } from './unsubscribe.service';

class UnsubscribeDto {
  @IsString()
  @MaxLength(400)
  token!: string;
}

@Controller('notifications')
export class UnsubscribeController {
  constructor(private readonly unsubscribe: UnsubscribeService) {}

  /**
   * Honour an unsubscribe link.
   *
   * Public and POST-only. Mail clients performing RFC 8058 one-click
   * unsubscribe POST to the List-Unsubscribe URL, and a GET would additionally
   * mean any link prefetcher that touched the email could opt someone out
   * without them ever clicking.
   */
  @Public()
  @Post('unsubscribe')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async optOut(@Body() dto: UnsubscribeDto) {
    return this.unsubscribe.unsubscribe(dto.token);
  }

  /** Opting back in requires a session — an emailed link cannot re-subscribe. */
  @Post('resubscribe')
  @HttpCode(HttpStatus.NO_CONTENT)
  async optIn(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.unsubscribe.resubscribe(user.id);
  }
}
