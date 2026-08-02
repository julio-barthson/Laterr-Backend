import { Module } from '@nestjs/common';

import { CalendarModule } from '../calendar/calendar.module';
import { MailModule } from '../mail/mail.module';
import { BookingMailService } from './booking-mail.service';
import { BookingRemindersService } from './booking-reminders.service';
import {
  BookingRequestsController,
  BookingsController,
} from './bookings.controller';
import { BookingsService } from './bookings.service';
import { PublicBookingController } from './public-booking.controller';
import { PublicBookingService } from './public-booking.service';

@Module({
  imports: [MailModule, CalendarModule],
  controllers: [
    PublicBookingController,
    BookingsController,
    BookingRequestsController,
  ],
  providers: [
    PublicBookingService,
    BookingsService,
    BookingMailService,
    BookingRemindersService,
  ],
  exports: [PublicBookingService, BookingsService, BookingMailService],
})
export class BookingModule {}
