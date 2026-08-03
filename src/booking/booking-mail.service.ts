import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { EnvironmentVariables } from '../config/env.validation';
import type { EventLocationType } from '../generated/prisma/enums';
import { MailService } from '../mail/mail.service';
import {
  bookingCancelledEmail,
  bookingConfirmedHostEmail,
  bookingConfirmedInviteeEmail,
  bookingReminderEmail,
  bookingRescheduledEmail,
  type BookingEmailContext,
} from '../mail/templates/booking';
import { meetingLinkEmail } from '../mail/templates/calendar';
import {
  bookingRequestDecidedEmail,
  bookingRequestReceivedEmail,
} from '../mail/templates/notifications';
import { PrismaService } from '../prisma/prisma.service';
import { buildIcs, icsSequence, type IcsMethod } from './ics';
import { formatInTz } from './tz';

/**
 * A single instant rendered in one zone, with the zone named.
 *
 * The name is not decoration: a booking request carries no invitee timezone, so
 * the reader may well be in a different one and has to be able to tell.
 */
function formatMoment(date: Date, timezone: string): string {
  return formatInTz(date, timezone, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  });
}

/** Human labels for the location enum, mirroring the frontend's. */
const LOCATION_LABELS: Record<EventLocationType, string> = {
  google_meet: 'Google Meet',
  zoom: 'Zoom',
  phone: 'Phone',
  in_person: 'In person',
  custom: 'Custom',
};

/**
 * Everything needed to write a booking email, loaded in one query.
 *
 * Deliberately re-read from the database rather than passed in from the caller:
 * the mutating services return narrow projections, and an email that quotes a
 * time or a name that is one write out of date is worse than no email.
 */
const BOOKING_SELECT = {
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
  cancelToken: true,
  createdAt: true,
  updatedAt: true,
  rescheduledFromStartsAt: true,
  rescheduledFromEndsAt: true,
  rescheduleReason: true,
  cancelReason: true,
  eventType: { select: { name: true, description: true, slug: true } },
  host: {
    select: {
      email: true,
      profile: {
        select: { displayName: true, username: true, timezone: true },
      },
    },
  },
} as const;

@Injectable()
export class BookingMailService {
  private readonly logger = new Logger(BookingMailService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly mail: MailService,
  ) {}

  private get frontendUrl(): string {
    return this.config.get('FRONTEND_URL', { infer: true }).replace(/\/$/, '');
  }

  /**
   * Send without blocking the caller.
   *
   * A booking must not fail because Mailjet is slow, and the invitee has
   * already seen a confirmation screen by the time this runs. `MailService`
   * retries transient failures internally and logs anything it gives up on, so
   * a drop is recorded even though nothing here waits for it.
   */
  private dispatch(send: Promise<unknown>, label: string): void {
    void send.catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to dispatch ${label}: ${message}`);
    });
  }

  private async load(bookingId: string) {
    return this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: BOOKING_SELECT,
    });
  }

  /** Both parties' emails share everything but the timezone they render in. */
  private contextFor(
    booking: NonNullable<Awaited<ReturnType<BookingMailService['load']>>>,
    recipient: 'host' | 'invitee',
  ): BookingEmailContext {
    const hostName =
      booking.host.profile?.displayName ??
      booking.host.profile?.username ??
      'your host';

    const location = booking.locationDetails
      ? `${LOCATION_LABELS[booking.locationType]} · ${booking.locationDetails}`
      : LOCATION_LABELS[booking.locationType];

    return {
      eventName: booking.eventType.name,
      host: { name: hostName, email: booking.host.email },
      invitee: { name: booking.inviteeName, email: booking.inviteeEmail },
      startsAt: booking.startsAt,
      endsAt: booking.endsAt,
      // The whole point of splitting by recipient: each side reads their own
      // wall clock. The host's zone can be unset, in which case UTC is the
      // honest fallback — it is labelled in the email either way.
      timezone:
        recipient === 'host'
          ? (booking.host.profile?.timezone ?? 'UTC')
          : booking.inviteeTimezone,
      location,
      meetingUrl: booking.meetingUrl ?? undefined,
      notes: booking.notes ?? undefined,
      manageUrl: `${this.frontendUrl}/bookings/${booking.cancelToken}`,
      supportEmail: this.mail.supportEmail,
    };
  }

  /**
   * The calendar invite to attach.
   *
   * `method=REQUEST` in the *content type* is what makes Gmail and Outlook
   * treat this as an invitation with accept/decline rather than a file to
   * download — the METHOD inside the body alone is not enough.
   */
  private invite(
    booking: NonNullable<Awaited<ReturnType<BookingMailService['load']>>>,
    context: BookingEmailContext,
    method: Exclude<IcsMethod, 'PUBLISH'>,
  ) {
    const content = buildIcs({
      uid: booking.id,
      title: booking.eventType.name,
      description: booking.eventType.description ?? undefined,
      location: context.location,
      startsAt: booking.startsAt,
      endsAt: booking.endsAt,
      url: booking.meetingUrl ?? undefined,
      organizerEmail: context.host.email,
      organizerName: context.host.name,
      attendeeEmail: context.invitee.email,
      attendeeName: context.invitee.name,
      method,
      sequence: icsSequence(booking.createdAt, booking.updatedAt),
    });

    return [
      {
        filename: 'invite.ics',
        contentType: `text/calendar; charset=utf-8; method=${method}`,
        content,
      },
    ];
  }

  /** New booking: confirmation to the invitee, notification to the host. */
  async sendBookingConfirmed(bookingId: string): Promise<void> {
    const booking = await this.load(bookingId);

    if (!booking) {
      this.logger.warn(
        `Cannot email confirmation: booking ${bookingId} is gone`,
      );
      return;
    }

    const inviteeContext = this.contextFor(booking, 'invitee');
    const hostContext = this.contextFor(booking, 'host');

    this.dispatch(
      this.mail.send({
        to: booking.inviteeEmail,
        toName: booking.inviteeName,
        // So the invitee can simply reply to the host rather than to a noreply
        // address nobody reads.
        replyTo: booking.host.email,
        retry: true,
        attachments: this.invite(booking, inviteeContext, 'REQUEST'),
        ...bookingConfirmedInviteeEmail(inviteeContext),
      }),
      'booking confirmation to invitee',
    );

    this.dispatch(
      this.mail.send({
        to: booking.host.email,
        toName: hostContext.host.name,
        replyTo: booking.inviteeEmail,
        retry: true,
        attachments: this.invite(booking, hostContext, 'REQUEST'),
        ...bookingConfirmedHostEmail(hostContext),
      }),
      'booking notification to host',
    );
  }

  /** Cancellation, to whichever party did not perform it — and to the one who did. */
  /**
   * Tell invitees their upcoming meetings are off, ahead of a cascade delete.
   *
   * Deleting an event type or a user cascade-deletes every booking hanging off
   * it, including confirmed future ones. Without this the invitee — who is not
   * a Laterr user, took no action, and gets no other signal — simply turns up.
   *
   * Everything is loaded and rendered *before* the caller deletes, because the
   * rows these messages describe are about to stop existing. The sends
   * themselves are detached, so they cannot hold up the deletion.
   */
  async sendCancelledBeforeRemoval(
    bookingIds: string[],
    reason: string,
  ): Promise<void> {
    if (bookingIds.length === 0) return;

    const bookings = await this.prisma.booking.findMany({
      where: { id: { in: bookingIds } },
      select: BOOKING_SELECT,
    });

    for (const booking of bookings) {
      const context = this.contextFor(booking, 'invitee');

      this.dispatch(
        this.mail.send({
          to: booking.inviteeEmail,
          toName: booking.inviteeName,
          retry: true,
          // A CANCEL invite so the entry leaves their calendar too. Without it
          // the meeting stays on the calendar of someone nobody can contact.
          attachments: this.invite(booking, context, 'CANCEL'),
          ...bookingCancelledEmail(
            {
              ...context,
              cancelledBy: 'host',
              reason,
              // No rebook link: the event type or the host is being removed, so
              // the page it would point at is about to 404.
            },
            'invitee',
          ),
        }),
        'cancellation ahead of removal',
      );
    }
  }

  async sendBookingCancelled(
    bookingId: string,
    cancelledBy: 'host' | 'invitee',
  ): Promise<void> {
    const booking = await this.load(bookingId);

    if (!booking) {
      this.logger.warn(
        `Cannot email cancellation: booking ${bookingId} is gone`,
      );
      return;
    }

    const inviteeContext = this.contextFor(booking, 'invitee');
    const hostContext = this.contextFor(booking, 'host');

    const rebookUrl = booking.host.profile?.username
      ? `${this.frontendUrl}/book/${booking.host.profile.username}/${booking.eventType.slug}`
      : undefined;

    this.dispatch(
      this.mail.send({
        to: booking.inviteeEmail,
        toName: booking.inviteeName,
        replyTo: booking.host.email,
        retry: true,
        // METHOD:CANCEL removes the entry from the calendar rather than
        // leaving a meeting nobody is going to attend.
        attachments: this.invite(booking, inviteeContext, 'CANCEL'),
        ...bookingCancelledEmail(
          {
            ...inviteeContext,
            cancelledBy,
            reason: booking.cancelReason ?? undefined,
            rebookUrl,
          },
          'invitee',
        ),
      }),
      'cancellation to invitee',
    );

    this.dispatch(
      this.mail.send({
        to: booking.host.email,
        toName: hostContext.host.name,
        retry: true,
        attachments: this.invite(booking, hostContext, 'CANCEL'),
        ...bookingCancelledEmail(
          {
            ...hostContext,
            cancelledBy,
            reason: booking.cancelReason ?? undefined,
          },
          'host',
        ),
      }),
      'cancellation to host',
    );
  }

  /** Reschedule: an updated invite that replaces the existing calendar entry. */
  async sendBookingRescheduled(bookingId: string): Promise<void> {
    const booking = await this.load(bookingId);

    if (!booking) {
      this.logger.warn(`Cannot email reschedule: booking ${bookingId} is gone`);
      return;
    }

    // Written by the reschedule itself. Without them there is no "was" to
    // show, so the email would claim a move it cannot describe.
    if (!booking.rescheduledFromStartsAt || !booking.rescheduledFromEndsAt) {
      this.logger.warn(
        `Booking ${bookingId} has no previous time recorded; skipping reschedule email`,
      );
      return;
    }

    const previousStartsAt = booking.rescheduledFromStartsAt;
    const previousEndsAt = booking.rescheduledFromEndsAt;

    for (const recipient of ['invitee', 'host'] as const) {
      const context = this.contextFor(booking, recipient);
      const to =
        recipient === 'invitee' ? booking.inviteeEmail : booking.host.email;

      this.dispatch(
        this.mail.send({
          to,
          toName:
            recipient === 'invitee' ? booking.inviteeName : context.host.name,
          replyTo:
            recipient === 'invitee' ? booking.host.email : booking.inviteeEmail,
          retry: true,
          attachments: this.invite(booking, context, 'REQUEST'),
          ...bookingRescheduledEmail(
            {
              ...context,
              previousStartsAt,
              previousEndsAt,
              reason: booking.rescheduleReason ?? undefined,
            },
            recipient,
          ),
        }),
        `reschedule to ${recipient}`,
      );
    }
  }

  /**
   * Send the invitee the joining link, once the host has one.
   *
   * The confirmation frequently goes out before a link exists — the host
   * creates the meeting afterwards — so without this the invitee holds a
   * booking they cannot join.
   */
  async sendMeetingLink(bookingId: string, changed: boolean): Promise<void> {
    const booking = await this.load(bookingId);

    if (!booking?.meetingUrl) return;

    // A cancelled meeting needs no joining link, and a past one is noise.
    if (booking.status === 'cancelled' || booking.startsAt <= new Date())
      return;

    const context = this.contextFor(booking, 'invitee');

    this.dispatch(
      this.mail.send({
        to: booking.inviteeEmail,
        toName: booking.inviteeName,
        replyTo: booking.host.email,
        retry: true,
        // An updated invite carries the new link onto their calendar too, so
        // the entry they will actually click at the time is correct.
        attachments: this.invite(booking, context, 'REQUEST'),
        ...meetingLinkEmail({
          eventName: booking.eventType.name,
          hostName: context.host.name,
          when: formatMoment(booking.startsAt, booking.inviteeTimezone),
          meetingUrl: booking.meetingUrl,
          manageUrl: context.manageUrl,
          changed,
          supportEmail: this.mail.supportEmail,
        }),
      }),
      'meeting link to invitee',
    );
  }

  // --- Booking requests ----------------------------------------------------
  // A request is not a booking: nothing is on anyone's calendar until the host
  // accepts, so none of these carry a calendar invite.

  /** Tells the host someone asked for a time. */
  async sendBookingRequestReceived(requestId: string): Promise<void> {
    const request = await this.prisma.bookingRequest.findUnique({
      where: { id: requestId },
      select: {
        guestName: true,
        guestEmail: true,
        message: true,
        preferredAt: true,
        host: {
          select: {
            email: true,
            profile: { select: { displayName: true, timezone: true } },
          },
        },
      },
    });

    if (!request) return;

    const hostName = request.host.profile?.displayName ?? 'there';

    this.dispatch(
      this.mail.send({
        to: request.host.email,
        toName: hostName,
        replyTo: request.guestEmail,
        retry: true,
        ...bookingRequestReceivedEmail({
          hostName,
          guestName: request.guestName,
          guestEmail: request.guestEmail,
          // The host's own zone — they are the one deciding whether it works.
          preferredAt: formatMoment(
            request.preferredAt,
            request.host.profile?.timezone ?? 'UTC',
          ),
          message: request.message ?? undefined,
          requestsUrl: `${this.frontendUrl}/inbox`,
          supportEmail: this.mail.supportEmail,
        }),
      }),
      'booking request to host',
    );
  }

  /** Tells the guest what the host decided. */
  async sendBookingRequestDecided(
    requestId: string,
    accepted: boolean,
  ): Promise<void> {
    const request = await this.prisma.bookingRequest.findUnique({
      where: { id: requestId },
      select: {
        guestName: true,
        guestEmail: true,
        preferredAt: true,
        host: {
          select: {
            email: true,
            profile: {
              select: { displayName: true, username: true, timezone: true },
            },
          },
        },
      },
    });

    if (!request) return;

    const hostName = request.host.profile?.displayName ?? 'Your host';

    this.dispatch(
      this.mail.send({
        to: request.guestEmail,
        toName: request.guestName,
        replyTo: request.host.email,
        retry: true,
        ...bookingRequestDecidedEmail({
          hostName,
          guestName: request.guestName,
          // The guest's zone is unknown — BookingRequest never captured one, so
          // the host's is the closest thing to a shared reference. It is
          // labelled in the output, so it cannot be silently misread.
          preferredAt: formatMoment(
            request.preferredAt,
            request.host.profile?.timezone ?? 'UTC',
          ),
          accepted,
          bookingUrl: request.host.profile?.username
            ? `${this.frontendUrl}/book/${request.host.profile.username}`
            : undefined,
          supportEmail: this.mail.supportEmail,
        }),
      }),
      `booking request ${accepted ? 'acceptance' : 'decline'} to guest`,
    );
  }

  /**
   * Reminder ahead of the meeting.
   *
   * Awaited rather than dispatched, unlike the rest of this service: the
   * scheduler needs to know whether the send worked before it stamps
   * `reminderSentAt`, or a failure would be recorded as a delivery and the
   * reminder would never be retried.
   */
  async sendBookingReminder(
    bookingId: string,
    leadLabel: string,
  ): Promise<boolean> {
    const booking = await this.load(bookingId);

    if (!booking || booking.status === 'cancelled') return false;

    const results = await Promise.all(
      (['invitee', 'host'] as const).map((recipient) => {
        const context = this.contextFor(booking, recipient);

        return this.mail.send({
          to:
            recipient === 'invitee' ? booking.inviteeEmail : booking.host.email,
          toName:
            recipient === 'invitee' ? booking.inviteeName : context.host.name,
          replyTo:
            recipient === 'invitee' ? booking.host.email : booking.inviteeEmail,
          retry: true,
          ...bookingReminderEmail({ ...context, leadLabel }, recipient),
        });
      }),
    );

    // Both must land before this is considered done. Treating a half-delivered
    // reminder as sent would silently drop one party's notice for good.
    return results.every(Boolean);
  }
}
