/**
 * `.ics` generation and add-to-calendar links, ported from the Lovable build's
 * `src/lib/ics.ts`. No external dependency.
 */

/** RFC 5545 UTC timestamp: 20260901T090000Z */
function formatUtc(date: Date): string {
  return (
    date.getUTCFullYear().toString() +
    String(date.getUTCMonth() + 1).padStart(2, '0') +
    String(date.getUTCDate()).padStart(2, '0') +
    'T' +
    String(date.getUTCHours()).padStart(2, '0') +
    String(date.getUTCMinutes()).padStart(2, '0') +
    String(date.getUTCSeconds()).padStart(2, '0') +
    'Z'
  );
}

/**
 * Escape per RFC 5545 §3.3.11. Backslash must be handled inside the same pass
 * as the other characters — escaping it separately afterwards would double the
 * backslashes this function itself introduced.
 */
function escapeText(value: string): string {
  return value.replace(/[\\;,\n]/g, (char) => {
    if (char === '\n') return '\\n';
    if (char === '\\') return '\\\\';
    if (char === ';') return '\\;';
    return '\\,';
  });
}

/**
 * `METHOD` decides what a mail client does with the file.
 *
 * `PUBLISH` is a plain event: the recipient may add it, and that is all — the
 * right choice for the download endpoint. `REQUEST` is an actual invitation,
 * which is what makes Gmail and Outlook render accept/decline buttons inline
 * and keep the event in sync. `CANCEL` withdraws a previously sent REQUEST.
 */
export type IcsMethod = 'PUBLISH' | 'REQUEST' | 'CANCEL';

export interface IcsOptions {
  uid: string;
  title: string;
  description?: string;
  location?: string;
  startsAt: string | Date;
  endsAt: string | Date;
  organizerEmail?: string;
  organizerName?: string;
  attendeeEmail?: string;
  attendeeName?: string;
  url?: string;
  /** Defaults to PUBLISH so existing callers are unchanged. */
  method?: IcsMethod;
  /**
   * Revision counter for this UID. A client ignores an update whose SEQUENCE is
   * not greater than the one it already holds, so a reschedule that reuses the
   * previous value is silently dropped — the invitee's calendar keeps the old
   * time and nothing appears to be wrong.
   *
   * See `icsSequence` for how this is derived without a dedicated column.
   */
  sequence?: number;
}

/**
 * A revision number for a booking, derived from its own timestamps.
 *
 * SEQUENCE only has to increase for a given UID, never to mean anything on its
 * own. Seconds-since-creation satisfies that without a schema column: Prisma's
 * `@updatedAt` moves on every write, so each successive invite for a booking
 * carries a strictly larger number, and the value stays far inside the 32-bit
 * range that RFC 5545 allows.
 *
 * The one case it cannot separate is two writes inside the same second, which
 * would need a booking rescheduled twice within a second to matter.
 */
export function icsSequence(createdAt: Date, updatedAt: Date): number {
  return Math.max(
    0,
    Math.floor((updatedAt.getTime() - createdAt.getTime()) / 1000),
  );
}

/**
 * `CN=` carries a display name inside a property parameter, where the escaping
 * rules are not the ones `escapeText` implements. A double quote would end the
 * quoted string early and a colon or semicolon would be read as structure, so
 * they are stripped rather than escaped — RFC 5545 gives no way to represent
 * them here.
 */
function quoteParam(value: string): string {
  return `"${value.replace(/[\\"^;:,\r\n]/g, ' ').trim()}"`;
}

export function buildIcs(options: IcsOptions): string {
  const method = options.method ?? 'PUBLISH';
  const cancelled = method === 'CANCEL';

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Laterr//Booking//EN',
    `METHOD:${method}`,
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    // Stable across the life of the booking. This is what lets a reschedule
    // update the existing calendar entry instead of adding a second one.
    `UID:${options.uid}@laterr`,
    `DTSTAMP:${formatUtc(new Date())}`,
    `DTSTART:${formatUtc(new Date(options.startsAt))}`,
    `DTEND:${formatUtc(new Date(options.endsAt))}`,
    `SEQUENCE:${options.sequence ?? 0}`,
    `SUMMARY:${escapeText(options.title)}`,
  ];

  if (options.description) {
    lines.push(`DESCRIPTION:${escapeText(options.description)}`);
  }
  if (options.location) {
    lines.push(`LOCATION:${escapeText(options.location)}`);
  }
  if (options.url) {
    lines.push(`URL:${escapeText(options.url)}`);
  }
  if (options.organizerEmail) {
    const cn = options.organizerName
      ? `;CN=${quoteParam(options.organizerName)}`
      : '';
    lines.push(`ORGANIZER${cn}:mailto:${options.organizerEmail}`);
  }
  if (options.attendeeEmail) {
    const cn = options.attendeeName
      ? `;CN=${quoteParam(options.attendeeName)}`
      : '';

    // PARTSTAT differs by method: an invitation is awaiting a reply, whereas a
    // cancellation is not asking for one. Leaving RSVP=TRUE on a CANCEL makes
    // some clients prompt the invitee to respond to an event being withdrawn.
    const partstat = cancelled
      ? ';PARTSTAT=NEEDS-ACTION'
      : ';PARTSTAT=NEEDS-ACTION;RSVP=TRUE';

    lines.push(
      `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT${partstat}${cn}:mailto:${options.attendeeEmail}`,
    );
  }

  // Without STATUS the client sees a CANCEL envelope wrapping an event that
  // still claims to be happening, and behaviour diverges between clients.
  lines.push(`STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`);

  lines.push('END:VEVENT', 'END:VCALENDAR');

  // CRLF is required by RFC 5545; LF-only files are rejected by some clients.
  return lines.join('\r\n');
}

export interface CalendarLinkOptions {
  title: string;
  startsAt: string | Date;
  endsAt: string | Date;
  description?: string;
  location?: string;
}

export function googleCalendarUrl(options: CalendarLinkOptions): string {
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: options.title,
    dates: `${formatUtc(new Date(options.startsAt))}/${formatUtc(new Date(options.endsAt))}`,
  });

  if (options.description) params.set('details', options.description);
  if (options.location) params.set('location', options.location);

  return `https://www.google.com/calendar/render?${params.toString()}`;
}

export function outlookCalendarUrl(options: CalendarLinkOptions): string {
  const params = new URLSearchParams({
    path: '/calendar/action/compose',
    rru: 'addevent',
    subject: options.title,
    startdt: new Date(options.startsAt).toISOString(),
    enddt: new Date(options.endsAt).toISOString(),
  });

  if (options.description) params.set('body', options.description);
  if (options.location) params.set('location', options.location);

  return `https://outlook.live.com/calendar/0/deeplink/compose?${params.toString()}`;
}
