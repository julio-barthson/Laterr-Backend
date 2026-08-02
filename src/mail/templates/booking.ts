import { formatInTz } from '../../booking/tz';
import type { RenderedEmail } from '../mail.types';
import {
  button,
  escapeHtml,
  fallbackLink,
  layout,
  muted,
  paragraph,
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

/**
 * The when/who/where block every booking email carries.
 *
 * A table rather than a list because Outlook collapses the margins on stacked
 * paragraphs, which turns the details into an unreadable run of text.
 */
function detailsTable(rows: Array<[string, string]>): string {
  const cells = rows
    .map(
      ([label, value]) => `
        <tr>
          <td style="padding:6px 16px 6px 0;font-family:Helvetica,Arial,sans-serif;font-size:13px;color:#6b7683;white-space:nowrap;vertical-align:top;">${escapeHtml(label)}</td>
          <td style="padding:6px 0;font-family:Helvetica,Arial,sans-serif;font-size:15px;color:#242b33;vertical-align:top;">${escapeHtml(value)}</td>
        </tr>`,
    )
    .join('');

  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;">${cells}</table>`;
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

/** Confirmation to the person who booked. */
export function bookingConfirmedInviteeEmail(
  context: BookingEmailContext,
): RenderedEmail {
  const heading = `You're booked with ${context.host.name}`;

  const bodyHtml = [
    paragraph(
      `Your ${escapeHtml(context.eventName)} with ${escapeHtml(context.host.name)} is confirmed. The invitation is attached, so it can go straight onto your calendar.`,
    ),
    detailsTable(detailRows(context)),
    context.meetingUrl ? button(context.meetingUrl, 'Join the meeting') : '',
    muted('Need to change it?'),
    fallbackLink(context.manageUrl),
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject: `Confirmed: ${context.eventName} with ${context.host.name}`,
    campaign: 'booking-confirmed-invitee',
    html: layout({ heading, bodyHtml, supportEmail: context.supportEmail }),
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
    detailsTable([
      ...detailRows(context),
      ['Who', `${context.invitee.name} (${context.invitee.email})`],
    ]),
    context.meetingUrl ? button(context.meetingUrl, 'Join the meeting') : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject: `New booking: ${context.eventName} with ${context.invitee.name}`,
    campaign: 'booking-confirmed-host',
    html: layout({ heading, bodyHtml, supportEmail: context.supportEmail }),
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
    paragraph(escapeHtml(opener)),
    detailsTable(detailRows(context)),
    context.reason
      ? paragraph(`<strong>Reason:</strong> ${escapeHtml(context.reason)}`)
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
      bodyHtml,
      supportEmail: context.supportEmail,
    }),
    text: [
      opener,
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
    detailsTable([...detailRows(context), ['Was', previous]]),
    context.reason
      ? paragraph(`<strong>Reason:</strong> ${escapeHtml(context.reason)}`)
      : '',
    context.meetingUrl ? button(context.meetingUrl, 'Join the meeting') : '',
    muted('Need to change it again?'),
    fallbackLink(context.manageUrl),
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject: `Rescheduled: ${context.eventName}`,
    campaign: `booking-rescheduled-${recipient}`,
    html: layout({
      heading: 'Booking rescheduled',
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
    detailsTable(detailRows(context)),
    context.meetingUrl ? button(context.meetingUrl, 'Join the meeting') : '',
    recipient === 'invitee'
      ? muted(
          `Can't make it? Let ${escapeHtml(context.host.name)} know by cancelling rather than leaving them waiting.`,
        )
      : '',
    recipient === 'invitee' ? fallbackLink(context.manageUrl) : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject: `Reminder: ${context.eventName} ${context.leadLabel}`,
    campaign: `booking-reminder-${recipient}`,
    html: layout({
      heading: `Starting ${context.leadLabel}`,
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
