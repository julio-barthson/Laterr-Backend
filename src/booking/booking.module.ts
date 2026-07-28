import { Module } from '@nestjs/common';

import {
  BookingRequestsController,
  BookingsController,
} from './bookings.controller';
import { BookingsService } from './bookings.service';
import { PublicBookingController } from './public-booking.controller';
import { PublicBookingService } from './public-booking.service';

@Module({
  controllers: [
    PublicBookingController,
    BookingsController,
    BookingRequestsController,
  ],
  providers: [PublicBookingService, BookingsService],
  exports: [PublicBookingService, BookingsService],
})
export class BookingModule {}
