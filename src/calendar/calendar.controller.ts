import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';

import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import type { EnvironmentVariables } from '../config/env.validation';
import { CalendarService } from './calendar.service';

@Controller('calendar')
export class CalendarController {
  constructor(
    private readonly calendar: CalendarService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  /** Lets the settings page hide the whole section on a deployment without keys. */
  @Get('capabilities')
  capabilities() {
    return { google: this.calendar.configured };
  }

  @Get('connections')
  listConnections(@CurrentUser() user: AuthenticatedUser) {
    return this.calendar.listConnections(user.id);
  }

  /**
   * The Google consent URL, returned as JSON rather than a redirect.
   *
   * A 302 from an XHR would be followed by the browser and land Google's HTML
   * inside a fetch, so the client opens the URL itself.
   */
  @Get('google/authorize')
  authorize(@CurrentUser() user: AuthenticatedUser) {
    return { url: this.calendar.authorizeUrl(user.id) };
  }

  /**
   * Google's redirect target.
   *
   * Public because it arrives from Google, not from the app — the acting user
   * comes from the signed `state`, never from a session. Always ends in a
   * redirect back to settings so the host sees the outcome in the UI rather
   * than as raw JSON.
   */
  @Public()
  @Get('google/callback')
  async googleCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    const settings = `${this.config.get('FRONTEND_URL', { infer: true })}/settings`;

    // The host pressed "Cancel" on Google's consent screen.
    if (error) {
      response.redirect(`${settings}?calendar=cancelled`);
      return;
    }

    if (!code || !state) {
      throw new BadRequestException(
        'Google did not return an authorization code',
      );
    }

    try {
      await this.calendar.completeGoogleConnect(code, state);
      response.redirect(`${settings}?calendar=connected`);
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : 'Could not connect';

      response.redirect(
        `${settings}?calendar=failed&reason=${encodeURIComponent(message)}`,
      );
    }
  }

  @Delete('connections/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  disconnect(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.calendar.disconnect(user.id, id);
  }
}
