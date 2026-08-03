import { Module } from '@nestjs/common';

import { BookingModule } from '../booking/booking.module';
import { EventTypesController } from './event-types.controller';
import { EventTypesService } from './event-types.service';

@Module({
  // For BookingMailService, so deleting an event type can tell the people who
  // had booked it. BookingModule does not import this one, so no cycle.
  imports: [BookingModule],
  controllers: [EventTypesController],
  providers: [EventTypesService],
  exports: [EventTypesService],
})
export class EventTypesModule {}
