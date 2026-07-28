import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { BookingsService } from './bookings.service';
import {
  AddBookingNoteDto,
  CreateBookingRequestDto,
  ListBookingsQueryDto,
  RespondToRequestDto,
  SetBookingStatusDto,
  SetMeetingUrlDto,
} from './dto/host-bookings.dto';

/** Host-side management. Backs the /meetings page. */
@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListBookingsQueryDto,
  ) {
    return this.bookings.list(user.id, query);
  }

  @Get('export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="bookings.csv"')
  exportCsv(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListBookingsQueryDto,
  ) {
    return this.bookings.exportCsv(user.id, query);
  }

  @Get(':id')
  findOne(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.bookings.findOne(user.id, id);
  }

  @Patch(':id/status')
  setStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetBookingStatusDto,
  ) {
    return this.bookings.setStatus(user.id, id, dto.status);
  }

  @Patch(':id/meeting-url')
  setMeetingUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetMeetingUrlDto,
  ) {
    return this.bookings.setMeetingUrl(user.id, id, dto.meetingUrl ?? null);
  }

  @Patch(':id/notes')
  addNote(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddBookingNoteDto,
  ) {
    return this.bookings.addNote(user.id, id, dto.notes ?? null);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.bookings.remove(user.id, id);
  }
}

/** Freeform "request a time" submissions, separate from real bookings. */
@Controller('booking-requests')
export class BookingRequestsController {
  constructor(private readonly bookings: BookingsService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.bookings.listRequests(user.id);
  }

  @Patch(':id/respond')
  respond(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RespondToRequestDto,
  ) {
    return this.bookings.respondToRequest(user.id, id, dto.action);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.bookings.removeRequest(user.id, id);
  }

  /** Anyone may ask a host with a public page for a time. */
  @Public()
  @Post('public/:username')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  create(
    @Param('username') username: string,
    @Body() dto: CreateBookingRequestDto,
  ) {
    return this.bookings.createRequest({ username, ...dto });
  }
}
