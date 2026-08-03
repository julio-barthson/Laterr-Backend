import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { mutateOwned, requireFound } from '../common/ownership';
import { BookingStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { BookingMailService } from './booking-mail.service';
import type { ListBookingsQueryDto } from './dto/host-bookings.dto';

/** Tabs on the /meetings page. */
export type BookingTab = 'upcoming' | 'past' | 'cancelled' | 'all';

@Injectable()
export class BookingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bookingMail: BookingMailService,
  ) {}

  /** Every method scopes on hostId — the host is the only authenticated party. */
  async list(actorId: string, query: ListBookingsQueryDto) {
    const now = new Date();

    const tabFilter = (() => {
      switch (query.tab) {
        case 'upcoming':
          return {
            startsAt: { gte: now },
            status: { not: BookingStatus.cancelled },
          };
        case 'past':
          return {
            startsAt: { lt: now },
            status: { not: BookingStatus.cancelled },
          };
        case 'cancelled':
          return { status: BookingStatus.cancelled };
        default:
          return {};
      }
    })();

    return this.prisma.booking.findMany({
      where: {
        hostId: actorId,
        eventTypeId: query.eventTypeId,
        ...tabFilter,
      },
      orderBy: { startsAt: query.tab === 'past' ? 'desc' : 'asc' },
      take: query.limit ?? 200,
      include: {
        eventType: {
          select: { id: true, name: true, slug: true, color: true },
        },
        answers: {
          select: {
            id: true,
            answer: true,
            question: { select: { id: true, label: true, qtype: true } },
          },
        },
      },
    });
  }

  async findOne(actorId: string, id: string) {
    const booking = await this.prisma.booking.findFirst({
      where: { id, hostId: actorId },
      include: {
        eventType: true,
        answers: {
          select: {
            id: true,
            answer: true,
            question: { select: { id: true, label: true, qtype: true } },
          },
        },
      },
    });

    return requireFound(booking, 'Booking');
  }

  async setStatus(actorId: string, id: string, status: BookingStatus) {
    // Cancelling through this path must still stamp cancelledAt, or the row
    // ends up cancelled with no record of when.
    const extra =
      status === BookingStatus.cancelled ? { cancelledAt: new Date() } : {};

    await mutateOwned(
      () =>
        this.prisma.booking.updateMany({
          where: { id, hostId: actorId },
          data: { status, ...extra },
        }),
      'Booking',
    );

    // Only cancellation is worth an email. The other statuses — completed,
    // no_show — are the host's own bookkeeping, and mailing the invitee that
    // they were marked a no-show would pick a fight rather than inform anyone.
    if (status === BookingStatus.cancelled) {
      await this.bookingMail.sendBookingCancelled(id, 'host');
    }

    return this.findOne(actorId, id);
  }

  async setMeetingUrl(actorId: string, id: string, meetingUrl: string | null) {
    // Read first so the email can tell a first link from a replacement, and so
    // a no-op save does not mail anyone.
    const before = await this.prisma.booking.findFirst({
      where: { id, hostId: actorId },
      select: { meetingUrl: true },
    });

    await mutateOwned(
      () =>
        this.prisma.booking.updateMany({
          where: { id, hostId: actorId },
          data: { meetingUrl },
        }),
      'Booking',
    );

    // Only when there is now a link and it actually changed. Clearing one is
    // not worth an email — there is nothing for the invitee to do about it.
    if (meetingUrl && before?.meetingUrl !== meetingUrl) {
      await this.bookingMail.sendMeetingLink(id, Boolean(before?.meetingUrl));
    }

    return this.findOne(actorId, id);
  }

  async addNote(actorId: string, id: string, notes: string | null) {
    await mutateOwned(
      () =>
        this.prisma.booking.updateMany({
          where: { id, hostId: actorId },
          data: { notes },
        }),
      'Booking',
    );

    return this.findOne(actorId, id);
  }

  async remove(actorId: string, id: string) {
    await mutateOwned(
      () => this.prisma.booking.deleteMany({ where: { id, hostId: actorId } }),
      'Booking',
    );
  }

  /** CSV export for the meetings page. */
  async exportCsv(actorId: string, query: ListBookingsQueryDto) {
    const bookings = await this.list(actorId, { ...query, limit: 5000 });

    const header = [
      'id',
      'event_type',
      'invitee_name',
      'invitee_email',
      'invitee_timezone',
      'starts_at',
      'ends_at',
      'status',
      'location_type',
      'created_at',
    ];

    const rows = bookings.map((booking) => [
      booking.id,
      booking.eventType.name,
      booking.inviteeName,
      booking.inviteeEmail,
      booking.inviteeTimezone,
      booking.startsAt.toISOString(),
      booking.endsAt.toISOString(),
      booking.status,
      booking.locationType,
      booking.createdAt.toISOString(),
    ]);

    return [header, ...rows]
      .map((row) => row.map(csvCell).join(','))
      .join('\r\n');
  }

  async respondToRequest(
    actorId: string,
    id: string,
    action: 'accept' | 'decline',
  ) {
    const status = action === 'accept' ? 'accepted' : 'declined';

    const request = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.bookingRequest.updateMany({
        // Only pending requests can be answered, so a double-submit cannot flip
        // an already-declined request to accepted — and, since the schedule is
        // written after this, cannot create the schedule twice either. The
        // original inserted the schedule *first* and filtered on id alone, so a
        // double-click produced two calendar entries.
        where: { id, hostId: actorId, status: 'pending' },
        data: { status },
      });

      if (count === 0) {
        throw new NotFoundException('Booking request not found');
      }

      const request = requireFound(
        await tx.bookingRequest.findFirst({ where: { id, hostId: actorId } }),
        'Booking request',
      );

      // Accepting puts it on the host's calendar. The UI has always claimed
      // this ("Accepted — added to your calendar") and the original did it too.
      //
      // No freemium quota check, matching the original: the limit exists to cap
      // what a user creates for themselves, and refusing to record a meeting
      // someone else asked for would be a strange place to enforce it.
      if (action === 'accept') {
        await tx.schedule.create({
          data: {
            userId: actorId,
            category: 'meeting',
            title: `Meeting with ${request.guestName}`,
            description: request.message,
            startsAt: request.preferredAt,
            recipient: request.guestEmail,
          },
        });
      }

      return request;
    });

    // After the commit. The `status: 'pending'` guard above means a
    // double-submit updates nothing and throws, so this cannot mail twice.
    await this.bookingMail.sendBookingRequestDecided(
      request.id,
      action === 'accept',
    );

    return request;
  }

  listRequests(actorId: string) {
    return this.prisma.bookingRequest.findMany({
      where: { hostId: actorId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async removeRequest(actorId: string, id: string) {
    await mutateOwned(
      () =>
        this.prisma.bookingRequest.deleteMany({
          where: { id, hostId: actorId },
        }),
      'Booking request',
    );
  }

  /** Public: anyone may ask a host with a public page for a time. */
  async createRequest(input: {
    username: string;
    guestName: string;
    guestEmail: string;
    message?: string;
    preferredAt: string;
  }) {
    const profile = await this.prisma.profile.findFirst({
      // The original policy required a non-null username: no public page, no
      // requests.
      where: { username: input.username.toLowerCase() },
      select: { id: true },
    });

    if (!profile) {
      throw new BadRequestException('That host is not accepting requests');
    }

    const preferredAt = new Date(input.preferredAt);

    if (Number.isNaN(preferredAt.getTime())) {
      throw new BadRequestException('preferredAt is not a valid date');
    }

    const created = await this.prisma.bookingRequest.create({
      data: {
        hostId: profile.id,
        guestName: input.guestName,
        guestEmail: input.guestEmail,
        message: input.message ?? null,
        preferredAt,
      },
      select: { id: true, createdAt: true },
    });

    await this.bookingMail.sendBookingRequestReceived(created.id);

    return created;
  }
}

/** RFC 4180: quote when the value contains a delimiter, quote or newline. */
function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }

  return value;
}
