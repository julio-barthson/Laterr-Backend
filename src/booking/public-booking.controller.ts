import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { Public } from '../auth/decorators/public.decorator';
import {
  CancelBookingDto,
  CreateBookingDto,
  RescheduleBookingDto,
  SlotsQueryDto,
} from './dto/public-booking.dto';
import { PublicBookingService } from './public-booking.service';

/**
 * Unauthenticated booking surface. Every route is @Public, so each one is
 * responsible for its own limits — there is no session to lean on.
 */
@Public()
@Controller('public')
export class PublicBookingController {
  constructor(private readonly booking: PublicBookingService) {}

  @Get('hosts/:username')
  findHost(@Param('username') username: string) {
    return this.booking.findHost(username);
  }

  @Get('hosts/:username/:slug')
  findEventType(
    @Param('username') username: string,
    @Param('slug') slug: string,
  ) {
    return this.booking.findEventType(username, slug);
  }

  /** Read-only but expensive, so limited more tightly than the global default. */
  @Get('hosts/:username/:slug/slots')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  listSlots(
    @Param('username') username: string,
    @Param('slug') slug: string,
    @Query() query: SlotsQueryDto,
  ) {
    return this.booking.listSlots(username, slug, query);
  }

  @Post('hosts/:username/:slug/bookings')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  createBooking(
    @Param('username') username: string,
    @Param('slug') slug: string,
    @Body() dto: CreateBookingDto,
  ) {
    return this.booking.createBooking(username, slug, dto);
  }

  // --- Token-addressed routes ---------------------------------------------
  // The cancel token is the invitee's only credential. Lookups match on the
  // token alone — never on a token plus a caller-supplied id.

  @Get('bookings/:token')
  findByToken(@Param('token') token: string) {
    return this.booking.findByToken(token);
  }

  @Get('bookings/:token/ics')
  @Header('Content-Type', 'text/calendar; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="booking.ics"')
  ics(@Param('token') token: string) {
    return this.booking.icsForToken(token);
  }

  @Post('bookings/:token/cancel')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  cancel(@Param('token') token: string, @Body() dto: CancelBookingDto) {
    return this.booking.cancelByToken(token, dto);
  }

  @Post('bookings/:token/reschedule')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  reschedule(@Param('token') token: string, @Body() dto: RescheduleBookingDto) {
    return this.booking.rescheduleByToken(token, dto);
  }
}
