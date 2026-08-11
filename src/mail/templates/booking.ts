import { formatInTz } from '../../booking/tz';
import type { RenderedEmail } from '../mail.types';
import {
  button,
  callout,
  details,
  escapeHtml,
  fallbackLink,
  layout,
  paragraph,
  secondaryButton,
} from './layout';

/**
 * Booking lifecycle email.
 *
 * Every template here takes the recipient's own timezone and renders every time
 * in it. Nothing renders a time in the sender's zone, or in UTC: a host in
 * Lagos and an invitee in Toronto must each read their own wall clock, and
 * getting this wrong is the most common defect in booking email.
 */

export interface BookingParty {
  name: string;
  email: string;
}

export interface BookingEmailContext {
  eventName: string;
  host: BookingParty;
  invitee: BookingParty;
  startsAt: Date;
  endsAt: Date;
  /** The zone to render every time in — the recipient's, never the sender's. */
  timezone: string;
  location?: string;
  meetingUrl?: string;
  notes?: string;
  /** Public page for this booking, carrying the cancel token. */
  manageUrl: string;
  supportEmail?: string;
}

/** "Monday, 1 September 2026" */
function formatDay(date: Date, timezone: string): string {
  return formatInTz(date, timezone, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

/** "09:00 – 09:30 (GMT+1)" — the zone is named, never assumed. */
function formatTimeRange(
  startsAt: Date,
  endsAt: Date,
  timezone: string,
): string {
  const start = formatInTz(startsAt, timezone, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  const end = formatInTz(endsAt, timezone, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  const zone = formatInTz(startsAt, timezone, {
    timeZoneName: 'short',
  })
    .split(', ')
    .pop();

  return `${start} – ${end}${zone ? ` (${zone})` : ''}`;
}

function detailRows(context: BookingEmailContext): Array<[string, string]> {
  const rows: Array<[string, string]> = [
    ['When', formatDay(context.startsAt, context.timezone)],
    [
      'Time',
      formatTimeRange(context.startsAt, context.endsAt, context.timezone),
    ],
  ];

  if (context.location) rows.push(['Where', context.location]);
  if (context.notes) rows.push(['Notes', context.notes]);

  return rows;
}

function textDetails(context: BookingEmailContext): string[] {
  const lines = [
    `When:  ${formatDay(context.startsAt, context.timezone)}`,
    `Time:  ${formatTimeRange(context.startsAt, context.endsAt, context.timezone)}`,
  ];

  if (context.location) lines.push(`Where: ${context.location}`);
  if (context.meetingUrl) lines.push(`Link:  ${context.meetingUrl}`);
  if (context.notes) lines.push(`Notes: ${context.notes}`);

  return lines;
}

/**
 * "Cancel or reschedule" as an outlined pill plus the bare URL.
 *
 * The URL stays visible: the manage link carries the cancel token, and an
 * invitee whose client strips the button still needs a way to get out of a
 * meeting they can no longer make.
 */
function manageBlock(manageUrl: string, label: string): string {
  return [secondaryButton(manageUrl, label), fallbackLink(manageUrl)].join(
    '\n',
  );
}

/** Confirmation to the person who booked. */
export function bookingConfirmedInviteeEmail(
  context: BookingEmailContext,
): RenderedEmail {
  const heading = `You're booked with ${context.host.name}`;

  const bodyHtml = [
    paragraph(
      `Your ${escapeHtml(context.eventName)} with ${escapeHtml(context.host.name)} is confirmed. The invitation is attached, so it can go straight onto your calendar.`,
    ),
    details(detailRows(context), 'positive'),
    context.meetingUrl ? button(context.meetingUrl, 'Join the meeting') : '',
    manageBlock(context.manageUrl, 'Cancel or reschedule'),
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject: `Confirmed: ${context.eventName} with ${context.host.name}`,
    campaign: 'booking-confirmed-invitee',
    html: layout({
      heading,
      eyebrow: 'Booking confirmed',
      preheader: `${formatDay(context.startsAt, context.timezone)}, ${formatTimeRange(context.startsAt, context.endsAt, context.timezone)}`,
      tone: 'positive',
      bodyHtml,
      supportEmail: context.supportEmail,
    }),
    text: [
      `Your ${context.eventName} with ${context.host.name} is confirmed.`,
      '',
      ...textDetails(context),
      '',
      'Cancel or reschedule:',
      context.manageUrl,
    ].join('\n'),
  };
}

/** The "you have a new booking" notice to the host. */
export function bookingConfirmedHostEmail(
  context: BookingEmailContext,
): RenderedEmail {
  const heading = 'New booking';

  const bodyHtml = [
    paragraph(
      `${escapeHtml(context.invitee.name)} booked your ${escapeHtml(context.eventName)}.`,
    ),
    details(
      [
        ...detailRows(context),
        ['Who', `${context.invitee.name} (${context.invitee.email})`],
      ],
      'positive',
    ),
    context.meetingUrl ? button(context.meetingUrl, 'Join the meeting') : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject: `New booking: ${context.eventName} with ${context.invitee.name}`,
    campaign: 'booking-confirmed-host',
    html: layout({
      heading,
      eyebrow: 'On your calendar',
      preheader: `${context.invitee.name} — ${formatDay(context.startsAt, context.timezone)}, ${formatTimeRange(context.startsAt, context.endsAt, context.timezone)}`,
      tone: 'positive',
      bodyHtml,
      supportEmail: context.supportEmail,
    }),
    text: [
      `${context.invitee.name} booked your ${context.eventName}.`,
      '',
      ...textDetails(context),
      `Who:   ${context.invitee.name} (${context.invitee.email})`,
    ].join('\n'),
  };
}

export interface BookingCancelledContext extends BookingEmailContext {
  reason?: string;
  /** Shapes the copy — "you cancelled" reads wrong when you did not. */
  cancelledBy: 'host' | 'invitee';
  /** Where the recipient can book again, if they are the invitee. */
  rebookUrl?: string;
}

export function bookingCancelledEmail(
  context: BookingCancelledContext,
  recipient: 'host' | 'invitee',
): RenderedEmail {
  const other = recipient === 'host' ? context.invitee.name : context.host.name;

  const opener =
    context.cancelledBy === recipient
      ? `You cancelled your ${context.eventName} with ${other}.`
      : `${other} cancelled your ${context.eventName}.`;

  const bodyHtml = [
    paragraph(`${escapeHtml(opener)} It is off both calendars.`),
    details(detailRows(context), 'attention'),
    context.reason
      ? callout({
          eyebrow: 'Reason given',
          title: context.reason,
          tone: 'attention',
        })
      : '',
    recipient === 'invitee' && context.rebookUrl
      ? button(context.rebookUrl, 'Book another time')
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject: `Cancelled: ${context.eventName}`,
    campaign: `booking-cancelled-${recipient}`,
    html: layout({
      heading: 'Booking cancelled',
      eyebrow: 'No longer happening',
      preheader: `${context.eventName} on ${formatDay(context.startsAt, context.timezone)} is off.`,
      tone: 'attention',
      bodyHtml,
      supportEmail: context.supportEmail,
    }),
    text: [
      `${opener} It is off both calendars.`,
      '',
      ...textDetails(context),
      ...(context.reason ? ['', `Reason: ${context.reason}`] : []),
      ...(recipient === 'invitee' && context.rebookUrl
        ? ['', 'Book another time:', context.rebookUrl]
        : []),
    ].join('\n'),
  };
}

export interface BookingRescheduledContext extends BookingEmailContext {
  previousStartsAt: Date;
  previousEndsAt: Date;
  reason?: string;
}

export function bookingRescheduledEmail(
  context: BookingRescheduledContext,
  recipient: 'host' | 'invitee',
): RenderedEmail {
  const other = recipient === 'host' ? context.invitee.name : context.host.name;

  const previous = `${formatDay(context.previousStartsAt, context.timezone)}, ${formatTimeRange(
    context.previousStartsAt,
    context.previousEndsAt,
    context.timezone,
  )}`;

  const bodyHtml = [
    paragraph(
      `Your ${escapeHtml(context.eventName)} with ${escapeHtml(other)} has moved. The updated invitation is attached and will replace the old entry on your calendar.`,
    ),
    details([...detailRows(context), ['Was', previous]], 'attention'),
    context.reason
      ? callout({
          eyebrow: 'Reason given',
          title: context.reason,
          tone: 'attention',
        })
      : '',
    context.meetingUrl ? button(context.meetingUrl, 'Join the meeting') : '',
    manageBlock(context.manageUrl, 'Cancel or reschedule again'),
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject: `Rescheduled: ${context.eventName}`,
    campaign: `booking-rescheduled-${recipient}`,
    html: layout({
      heading: 'Booking rescheduled',
      eyebrow: 'New time',
      preheader: `Now ${formatDay(context.startsAt, context.timezone)}, ${formatTimeRange(context.startsAt, context.endsAt, context.timezone)}`,
      tone: 'attention',
      bodyHtml,
      supportEmail: context.supportEmail,
    }),
    text: [
      `Your ${context.eventName} with ${other} has moved.`,
      '',
      ...textDetails(context),
      `Was:   ${previous}`,
      ...(context.reason ? ['', `Reason: ${context.reason}`] : []),
      '',
      'Cancel or reschedule:',
      context.manageUrl,
    ].join('\n'),
  };
}

export interface BookingReminderContext extends BookingEmailContext {
  /** How far out the meeting is, already phrased — "in 24 hours", "in 1 hour". */
  leadLabel: string;
}

export function bookingReminderEmail(
  context: BookingReminderContext,
  recipient: 'host' | 'invitee',
): RenderedEmail {
  const other = recipient === 'host' ? context.invitee.name : context.host.name;

  const bodyHtml = [
    paragraph(
      `A reminder that your ${escapeHtml(context.eventName)} with ${escapeHtml(other)} starts ${escapeHtml(context.leadLabel)}.`,
    ),
    details(detailRows(context)),
    context.meetingUrl ? button(context.meetingUrl, 'Join the meeting') : '',
    recipient === 'invitee'
      ? callout({
          eyebrow: "Can't make it?",
          title: `Let ${context.host.name} know by cancelling.`,
          body: 'It frees the slot for someone else — and beats leaving them waiting.',
        })
      : '',
    recipient === 'invitee'
      ? manageBlock(context.manageUrl, 'Cancel or reschedule')
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject: `Reminder: ${context.eventName} ${context.leadLabel}`,
    campaign: `booking-reminder-${recipient}`,
    html: layout({
      heading: `Starting ${context.leadLabel}`,
      eyebrow: 'Reminder',
      preheader: `${context.eventName} with ${other} — ${formatTimeRange(context.startsAt, context.endsAt, context.timezone)}`,
      bodyHtml,
      supportEmail: context.supportEmail,
    }),
    text: [
      `A reminder that your ${context.eventName} with ${other} starts ${context.leadLabel}.`,
      '',
      ...textDetails(context),
      ...(recipient === 'invitee'
        ? ['', 'Cancel or reschedule:', context.manageUrl]
        : []),
    ].join('\n'),
  };
}
