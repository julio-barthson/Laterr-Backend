import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';

import { MailModule } from '../mail/mail.module';
import { CalendarController } from './calendar.controller';
import { CalendarService } from './calendar.service';
import { GoogleCalendarProvider } from './google-calendar.provider';

/**
 * External calendar connections.
 *
 * Exports CalendarService so the booking module can subtract a host's real
 * commitments from their public availability — the reason this exists.
 */
@Module({
  imports: [ConfigModule, JwtModule.register({}), MailModule],
  controllers: [CalendarController],
  providers: [CalendarService, GoogleCalendarProvider],
  exports: [CalendarService],
})
export class CalendarModule {}
