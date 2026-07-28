import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';

import { PrismaService } from '../prisma/prisma.service';
import { computeSlots, type DateOverride } from './availability';
import { buildIcs, googleCalendarUrl, outlookCalendarUrl } from './ics';
import { utcToZonedParts } from './tz';
import type {
  CancelBookingDto,
  CreateBookingDto,
  RescheduleBookingDto,
  SlotsQueryDto,
} from './dto/public-booking.dto';

/**
 * 18 random bytes as hex — 144 bits, matching the shape of the database default
 * (`encode(gen_random_bytes(18), 'hex')`).
 *
 * Generated here rather than relying on that default so the value is testable
 * and visible in one place. The database default stays as a backstop for any
 * insert that bypasses this service.
 */
function newCancelToken(): string {
  return randomBytes(18).toString('hex');
}

/**
 * DATE column to the YYYY-MM-DD key computeSlots matches on.
 *
 * Read back in UTC deliberately: a DATE has no timezone, and Prisma hands it
 * over as midnight UTC. Interpreting it in the host's zone would shift the day
 * by one for any host west of UTC.
 */
function toDateOverride(row: {
  theDate: Date;
  isClosed: boolean;
  startMin: number | null;
  endMin: number | null;
}): DateOverride {
  const parts = utcToZonedParts(row.theDate, 'UTC');

  return {
    theDate: `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`,
    isClosed: row.isClosed,
    startMin: row.startMin,
    endMin: row.endMin,
  };
}

/** Columns safe to return to an unauthenticated visitor. */
const PUBLIC_EVENT_SELECT = {
  id: true,
  ownerId: true,
  name: true,
  slug: true,
  description: true,
  color: true,
  durationMinutes: true,
  kind: true,
  locationType: true,
  locationDetails: true,
  bufferBeforeMin: true,
  bufferAfterMin: true,
  minNoticeMin: true,
  rollingDays: true,
  slotIncrementMin: true,
  capacity: true,
} as const;

@Injectable()
export class PublicBookingService {
  constructor(private readonly prisma: PrismaService) {}

  /** Host card plus their publicly bookable event types. */
  async findHost(username: string) {
    const profile = await this.prisma.profile.findFirst({
      where: { username: username.toLowerCase() },
      select: {
        id: true,
        username: true,
        displayName: true,
        avatarUrl: true,
        persona: true,
        timezone: true,
      },
    });

    if (!profile) {
      throw new NotFoundException('Host not found');
    }

    const eventTypes = await this.prisma.eventType.findMany({
      where: { ownerId: profile.id, isActive: true, isHidden: false },
      select: PUBLIC_EVENT_SELECT,
      orderBy: { createdAt: 'asc' },
    });

    return { host: profile, eventTypes };
  }

  /** A single event type plus its custom questions. */
  async findEventType(username: string, slug: string) {
    const { event, host } = await this.resolveEvent(username, slug);

    const questions = await this.prisma.eventQuestion.findMany({
      where: { eventTypeId: event.id },
      orderBy: { position: 'asc' },
      select: {
        id: true,
        label: true,
        qtype: true,
        options: true,
        isRequired: true,
        position: true,
      },
    });

    return { host, eventType: event, questions };
  }

  async listSlots(username: string, slug: string, query: SlotsQueryDto) {
    const { event, host } = await this.resolveEvent(username, slug);

    const now = new Date();
    const from = query.from ? new Date(query.from) : now;

    // The rolling window is the hard ceiling: a caller cannot widen `to` beyond
    // it to enumerate availability further out than the host allows.
    const rollingEnd = new Date(
      now.getTime() + event.rollingDays * 24 * 60 * 60 * 1000,
    );

    const requestedTo = query.to ? new Date(query.to) : rollingEnd;
    const to = requestedTo > rollingEnd ? rollingEnd : requestedTo;

    if (to <= from) {
      return { host, eventType: event, timezone: 'UTC', slots: [] };
    }

    const schedule = await this.prisma.availabilitySchedule.findFirst({
      where: { ownerId: event.ownerId, isDefault: true },
      include: { rules: true },
    });

    // No configured availability means nothing is bookable — never "everything".
    if (!schedule) {
      return { host, eventType: event, timezone: 'UTC', slots: [] };
    }

    const [overrides, bookings] = await Promise.all([
      this.prisma.dateOverride.findMany({
        where: { ownerId: event.ownerId },
        select: {
          theDate: true,
          isClosed: true,
          startMin: true,
          endMin: true,
        },
      }),
      this.prisma.booking.findMany({
        where: {
          hostId: event.ownerId,
          status: { not: 'cancelled' },
          startsAt: { lt: to },
          endsAt: { gt: from },
        },
        select: { startsAt: true, endsAt: true },
      }),
    ]);

    const slots = computeSlots({
      hostTz: schedule.timezone,
      durationMin: event.durationMinutes,
      bufferBeforeMin: event.bufferBeforeMin,
      bufferAfterMin: event.bufferAfterMin,
      minNoticeMin: event.minNoticeMin,
      slotIncrementMin: event.slotIncrementMin,
      rules: schedule.rules.map((rule) => ({
        weekday: rule.weekday,
        startMin: rule.startMin,
        endMin: rule.endMin,
      })),
      overrides: overrides.map(toDateOverride),
      bookings,
      from,
      to,
      now,
    });

    return { host, eventType: event, timezone: schedule.timezone, slots };
  }

  async createBooking(username: string, slug: string, dto: CreateBookingDto) {
    const { event } = await this.resolveEvent(username, slug);

    const startsAt = new Date(dto.startsAt);

    if (Number.isNaN(startsAt.getTime())) {
      throw new BadRequestException('startsAt is not a valid date');
    }

    const endsAt = new Date(
      startsAt.getTime() + event.durationMinutes * 60_000,
    );

    if (startsAt.getTime() < Date.now() + event.minNoticeMin * 60_000) {
      throw new BadRequestException('That time is too soon to book');
    }

    const questions = await this.prisma.eventQuestion.findMany({
      where: { eventTypeId: event.id },
      select: { id: true, isRequired: true },
    });

    this.assertRequiredAnswered(questions, dto.answers);

    // Serializable isolation, not a bare read-then-write. The original checked
    // for a clash and then inserted in two separate statements, so two requests
    // for the same slot could both pass the check and double-book the host.
    // Postgres aborts one of two conflicting serializable transactions, which
    // surfaces below as a 409.
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const clash = await tx.booking.findFirst({
            where: {
              hostId: event.ownerId,
              status: { not: 'cancelled' },
              startsAt: { lt: endsAt },
              endsAt: { gt: startsAt },
            },
            select: { id: true },
          });

          if (clash) {
            throw new ConflictException(
              'That time was just taken. Please pick another slot.',
            );
          }

          const booking = await tx.booking.create({
            data: {
              eventTypeId: event.id,
              hostId: event.ownerId,
              inviteeName: dto.inviteeName,
              inviteeEmail: dto.inviteeEmail,
              inviteeTimezone: dto.inviteeTimezone,
              startsAt,
              endsAt,
              status: 'confirmed',
              locationType: event.locationType,
              locationDetails: event.locationDetails,
              notes: dto.notes ?? null,
              cancelToken: newCancelToken(),
            },
            select: {
              id: true,
              cancelToken: true,
              startsAt: true,
              endsAt: true,
            },
          });

          const answers = (dto.answers ?? []).filter(
            (answer) => answer.answer !== undefined && answer.answer !== '',
          );

          if (answers.length > 0) {
            await tx.bookingAnswer.createMany({
              data: answers.map((answer) => ({
                bookingId: booking.id,
                questionId: answer.questionId,
                answer: answer.answer ?? null,
              })),
            });
          }

          return booking;
        },
        { isolationLevel: 'Serializable' },
      );
    } catch (error) {
      if (this.isSerializationFailure(error)) {
        throw new ConflictException(
          'That time was just taken. Please pick another slot.',
        );
      }

      throw error;
    }
  }

  /**
   * Look a booking up by its cancel token and nothing else.
   *
   * The token *is* the credential. Accepting a booking id alongside it and
   * filtering on both would mean the id had to be secret too; matching on the
   * token alone is what keeps the guarantee simple.
   */
  async findByToken(token: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { cancelToken: token },
      select: {
        id: true,
        status: true,
        startsAt: true,
        endsAt: true,
        inviteeName: true,
        inviteeEmail: true,
        inviteeTimezone: true,
        locationType: true,
        locationDetails: true,
        meetingUrl: true,
        notes: true,
        cancelledAt: true,
        cancelReason: true,
        rescheduledAt: true,
        eventType: {
          select: {
            name: true,
            slug: true,
            durationMinutes: true,
            description: true,
          },
        },
        host: {
          select: {
            profile: {
              select: { username: true, displayName: true, timezone: true },
            },
          },
        },
      },
    });

    if (!booking) {
      throw new NotFoundException('Booking not found');
    }

    return {
      ...booking,
      addToCalendar: {
        google: googleCalendarUrl({
          title: booking.eventType.name,
          startsAt: booking.startsAt,
          endsAt: booking.endsAt,
          description: booking.eventType.description ?? undefined,
          location: booking.locationDetails ?? undefined,
        }),
        outlook: outlookCalendarUrl({
          title: booking.eventType.name,
          startsAt: booking.startsAt,
          endsAt: booking.endsAt,
          description: booking.eventType.description ?? undefined,
          location: booking.locationDetails ?? undefined,
        }),
      },
    };
  }

  /** The `.ics` file for a booking, addressed by token. */
  async icsForToken(token: string): Promise<string> {
    const booking = await this.prisma.booking.findUnique({
      where: { cancelToken: token },
      select: {
        id: true,
        startsAt: true,
        endsAt: true,
        inviteeEmail: true,
        locationDetails: true,
        meetingUrl: true,
        eventType: { select: { name: true, description: true } },
        host: { select: { email: true } },
      },
    });

    if (!booking) {
      throw new NotFoundException('Booking not found');
    }

    return buildIcs({
      uid: booking.id,
      title: booking.eventType.name,
      description: booking.eventType.description ?? undefined,
      location: booking.locationDetails ?? undefined,
      startsAt: booking.startsAt,
      endsAt: booking.endsAt,
      url: booking.meetingUrl ?? undefined,
      organizerEmail: booking.host.email,
      attendeeEmail: booking.inviteeEmail,
    });
  }

  async cancelByToken(token: string, dto: CancelBookingDto) {
    const booking = await this.prisma.booking.findUnique({
      where: { cancelToken: token },
      select: { id: true, status: true },
    });

    if (!booking) {
      throw new NotFoundException('Booking not found');
    }

    if (booking.status === 'cancelled') {
      throw new BadRequestException('This booking is already cancelled');
    }

    await this.prisma.booking.update({
      where: { id: booking.id },
      data: {
        status: 'cancelled',
        cancelledAt: new Date(),
        cancelReason: dto.reason ?? null,
      },
    });

    return { ok: true };
  }

  async rescheduleByToken(token: string, dto: RescheduleBookingDto) {
    const booking = await this.prisma.booking.findUnique({
      where: { cancelToken: token },
      select: {
        id: true,
        hostId: true,
        status: true,
        startsAt: true,
        endsAt: true,
        eventType: {
          select: { durationMinutes: true, minNoticeMin: true },
        },
      },
    });

    if (!booking) {
      throw new NotFoundException('Booking not found');
    }

    if (booking.status === 'cancelled') {
      throw new BadRequestException(
        "This booking was cancelled and can't be rescheduled",
      );
    }

    const startsAt = new Date(dto.startsAt);

    if (Number.isNaN(startsAt.getTime())) {
      throw new BadRequestException('startsAt is not a valid date');
    }

    const endsAt = new Date(
      startsAt.getTime() + booking.eventType.durationMinutes * 60_000,
    );

    if (
      startsAt.getTime() <
      Date.now() + booking.eventType.minNoticeMin * 60_000
    ) {
      throw new BadRequestException('That time is too soon to book');
    }

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const clash = await tx.booking.findFirst({
            where: {
              hostId: booking.hostId,
              id: { not: booking.id },
              status: { not: 'cancelled' },
              startsAt: { lt: endsAt },
              endsAt: { gt: startsAt },
            },
            select: { id: true },
          });

          if (clash) {
            throw new ConflictException(
              'That time was just taken. Please pick another slot.',
            );
          }

          return tx.booking.update({
            where: { id: booking.id },
            data: {
              startsAt,
              endsAt,
              status: 'rescheduled',
              rescheduledFromStartsAt: booking.startsAt,
              rescheduledFromEndsAt: booking.endsAt,
              rescheduleReason: dto.reason ?? null,
              rescheduledAt: new Date(),
            },
            select: {
              id: true,
              startsAt: true,
              endsAt: true,
              cancelToken: true,
            },
          });
        },
        { isolationLevel: 'Serializable' },
      );
    } catch (error) {
      if (this.isSerializationFailure(error)) {
        throw new ConflictException(
          'That time was just taken. Please pick another slot.',
        );
      }

      throw error;
    }
  }

  /** Resolves username + slug to a bookable event type, or 404. */
  private async resolveEvent(username: string, slug: string) {
    const profile = await this.prisma.profile.findFirst({
      where: { username: username.toLowerCase() },
      select: {
        id: true,
        username: true,
        displayName: true,
        avatarUrl: true,
        persona: true,
        timezone: true,
      },
    });

    if (!profile) {
      throw new NotFoundException('Event type not found');
    }

    const event = await this.prisma.eventType.findFirst({
      where: {
        ownerId: profile.id,
        slug: slug.toLowerCase(),
        isActive: true,
        isHidden: false,
      },
      select: PUBLIC_EVENT_SELECT,
    });

    if (!event) {
      throw new NotFoundException('Event type not found');
    }

    return { event, host: profile };
  }

  /**
   * The original enforced required questions in the booking form only, so a
   * direct API call could skip them. `isRequired` is meaningless if it is not
   * checked server-side.
   */
  private assertRequiredAnswered(
    questions: Array<{ id: string; isRequired: boolean }>,
    answers: CreateBookingDto['answers'],
  ): void {
    const byId = new Map(questions.map((q) => [q.id, q]));

    for (const answer of answers ?? []) {
      if (!byId.has(answer.questionId)) {
        throw new BadRequestException(
          'An answer refers to a question that is not on this event type',
        );
      }
    }

    const provided = new Map(
      (answers ?? []).map((answer) => [answer.questionId, answer.answer]),
    );

    const missing = questions.filter((question) => {
      if (!question.isRequired) return false;
      const value = provided.get(question.id);
      return value === undefined || value.trim() === '';
    });

    if (missing.length > 0) {
      throw new BadRequestException(
        `Missing required answers: ${missing.map((q) => q.id).join(', ')}`,
      );
    }
  }

  /** Prisma maps Postgres 40001 serialization_failure to P2034. */
  private isSerializationFailure(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'P2034'
    );
  }
}
