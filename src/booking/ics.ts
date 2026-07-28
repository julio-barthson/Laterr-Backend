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

export interface IcsOptions {
  uid: string;
  title: string;
  description?: string;
  location?: string;
  startsAt: string | Date;
  endsAt: string | Date;
  organizerEmail?: string;
  attendeeEmail?: string;
  url?: string;
}

export function buildIcs(options: IcsOptions): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Laterr//Booking//EN',
    'METHOD:PUBLISH',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${options.uid}@laterr`,
    `DTSTAMP:${formatUtc(new Date())}`,
    `DTSTART:${formatUtc(new Date(options.startsAt))}`,
    `DTEND:${formatUtc(new Date(options.endsAt))}`,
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
    lines.push(`ORGANIZER:mailto:${options.organizerEmail}`);
  }
  if (options.attendeeEmail) {
    lines.push(`ATTENDEE;RSVP=TRUE:mailto:${options.attendeeEmail}`);
  }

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
