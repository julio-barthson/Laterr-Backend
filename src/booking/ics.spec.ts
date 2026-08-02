import {
  buildIcs,
  googleCalendarUrl,
  icsSequence,
  outlookCalendarUrl,
} from './ics';

const BASE = {
  uid: 'booking-123',
  title: 'Intro call',
  startsAt: '2026-09-01T09:00:00.000Z',
  endsAt: '2026-09-01T09:30:00.000Z',
};

describe('buildIcs', () => {
  it('emits a well-formed VCALENDAR/VEVENT envelope', () => {
    const ics = buildIcs(BASE);
    const lines = ics.split('\r\n');

    expect(lines[0]).toBe('BEGIN:VCALENDAR');
    expect(lines).toContain('VERSION:2.0');
    expect(lines).toContain('BEGIN:VEVENT');
    expect(lines[lines.length - 2]).toBe('END:VEVENT');
    expect(lines[lines.length - 1]).toBe('END:VCALENDAR');
  });

  it('uses CRLF line endings', () => {
    // RFC 5545 requires CRLF. Some clients reject LF-only files outright.
    const ics = buildIcs(BASE);

    expect(ics).toContain('\r\n');
    expect(ics.split('\r\n').some((line) => line.includes('\n'))).toBe(false);
  });

  it('formats timestamps as UTC basic-format', () => {
    const ics = buildIcs(BASE);

    expect(ics).toContain('DTSTART:20260901T090000Z');
    expect(ics).toContain('DTEND:20260901T093000Z');
    expect(ics).toMatch(/DTSTAMP:\d{8}T\d{6}Z/);
  });

  it('namespaces the UID', () => {
    expect(buildIcs(BASE)).toContain('UID:booking-123@laterr');
  });

  it('omits optional properties that were not supplied', () => {
    const ics = buildIcs(BASE);

    expect(ics).not.toContain('DESCRIPTION:');
    expect(ics).not.toContain('LOCATION:');
    expect(ics).not.toContain('ORGANIZER:');
    expect(ics).not.toContain('ATTENDEE');
    expect(ics).not.toContain('URL:');
  });

  it('includes optional properties when supplied', () => {
    const ics = buildIcs({
      ...BASE,
      description: 'A chat',
      location: 'Zoom',
      url: 'https://laterr.app/bookings/abc',
      organizerEmail: 'host@example.test',
      attendeeEmail: 'guest@example.test',
    });

    expect(ics).toContain('DESCRIPTION:A chat');
    expect(ics).toContain('LOCATION:Zoom');
    expect(ics).toContain('URL:https://laterr.app/bookings/abc');
    expect(ics).toContain('ORGANIZER:mailto:host@example.test');
    expect(ics).toContain(
      'ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:guest@example.test',
    );
  });

  describe('invitations (METHOD:REQUEST)', () => {
    it('defaults to PUBLISH so a plain download is not an invitation', () => {
      const ics = buildIcs(BASE);

      expect(ics).toContain('METHOD:PUBLISH');
      expect(ics).toContain('STATUS:CONFIRMED');
    });

    it('emits a REQUEST that clients render as an invitation', () => {
      const ics = buildIcs({
        ...BASE,
        method: 'REQUEST',
        organizerEmail: 'host@example.test',
        organizerName: 'Ada Lovelace',
        attendeeEmail: 'guest@example.test',
        attendeeName: 'Grace Hopper',
      });

      expect(ics).toContain('METHOD:REQUEST');
      expect(ics).toContain(
        'ORGANIZER;CN="Ada Lovelace":mailto:host@example.test',
      );
      expect(ics).toContain('RSVP=TRUE');
      expect(ics).toContain('CN="Grace Hopper"');
      expect(ics).toContain('STATUS:CONFIRMED');
    });

    it('withdraws an event with CANCEL and does not ask for an RSVP', () => {
      const ics = buildIcs({
        ...BASE,
        method: 'CANCEL',
        attendeeEmail: 'guest@example.test',
      });

      expect(ics).toContain('METHOD:CANCEL');
      expect(ics).toContain('STATUS:CANCELLED');
      // Prompting someone to accept an event being withdrawn is incoherent,
      // and some clients do exactly that if RSVP survives on a CANCEL.
      expect(ics).not.toContain('RSVP=TRUE');
    });

    it('keeps the UID stable so an update replaces rather than duplicates', () => {
      const first = buildIcs({ ...BASE, method: 'REQUEST', sequence: 0 });
      const updated = buildIcs({
        ...BASE,
        method: 'REQUEST',
        sequence: 4,
        startsAt: '2026-09-02T09:00:00.000Z',
        endsAt: '2026-09-02T09:30:00.000Z',
      });

      expect(first).toContain('UID:booking-123@laterr');
      expect(updated).toContain('UID:booking-123@laterr');
      expect(first).toContain('SEQUENCE:0');
      expect(updated).toContain('SEQUENCE:4');
    });

    it('strips characters that would break out of a CN parameter', () => {
      const ics = buildIcs({
        ...BASE,
        method: 'REQUEST',
        attendeeEmail: 'guest@example.test',
        attendeeName: 'Bad";ATTENDEE:mailto:evil@example.test',
      });

      const attendeeLines = ics
        .split('\r\n')
        .filter((line) => line.startsWith('ATTENDEE'));

      // One ATTENDEE line, not two: the injected property must not survive.
      expect(attendeeLines).toHaveLength(1);
      expect(ics).not.toContain('evil@example.test\r\n');
      expect(attendeeLines[0]).toContain('mailto:guest@example.test');
    });
  });

  describe('icsSequence', () => {
    it('starts at zero and grows with each update', () => {
      const created = new Date('2026-09-01T09:00:00.000Z');

      expect(icsSequence(created, created)).toBe(0);
      expect(icsSequence(created, new Date('2026-09-01T09:00:30.000Z'))).toBe(
        30,
      );
      // Strictly greater on a later write, which is all SEQUENCE has to be.
      expect(
        icsSequence(created, new Date('2026-09-02T09:00:00.000Z')),
      ).toBeGreaterThan(30);
    });

    it('never returns a negative sequence', () => {
      // Defensive: clock skew between writes must not produce a value that
      // makes a client discard the update.
      expect(
        icsSequence(
          new Date('2026-09-01T09:00:10.000Z'),
          new Date('2026-09-01T09:00:00.000Z'),
        ),
      ).toBe(0);
    });
  });

  describe('text escaping (RFC 5545 §3.3.11)', () => {
    it('escapes commas and semicolons', () => {
      const ics = buildIcs({ ...BASE, title: 'Design, review; part 2' });

      expect(ics).toContain('SUMMARY:Design\\, review\\; part 2');
    });

    it('escapes newlines as literal \\n', () => {
      const ics = buildIcs({ ...BASE, description: 'Line one\nLine two' });

      expect(ics).toContain('DESCRIPTION:Line one\\nLine two');
      // The escaped newline must not break the property onto a real new line.
      expect(
        ics.split('\r\n').filter((l) => l.startsWith('DESCRIPTION')),
      ).toHaveLength(1);
    });

    it('escapes a backslash exactly once', () => {
      // The single-pass replace matters here: escaping backslashes in a separate
      // pass would double the ones the other escapes just introduced.
      const ics = buildIcs({ ...BASE, title: 'a\\b' });

      expect(ics).toContain('SUMMARY:a\\\\b');
    });

    it('handles a backslash next to a comma', () => {
      const ics = buildIcs({ ...BASE, title: '\\,' });

      expect(ics).toContain('SUMMARY:\\\\\\,');
    });

    it('cannot be used to inject a calendar property', () => {
      const ics = buildIcs({
        ...BASE,
        title: 'Evil\nDTSTART:19700101T000000Z',
      });

      // The injected newline is escaped, so only the real DTSTART survives.
      expect(
        ics.split('\r\n').filter((line) => line.startsWith('DTSTART:')),
      ).toHaveLength(1);
      expect(ics).toContain('DTSTART:20260901T090000Z');
    });
  });
});

describe('googleCalendarUrl', () => {
  it('builds a TEMPLATE link with a UTC date range', () => {
    const url = new URL(googleCalendarUrl(BASE));

    expect(url.origin + url.pathname).toBe(
      'https://www.google.com/calendar/render',
    );
    expect(url.searchParams.get('action')).toBe('TEMPLATE');
    expect(url.searchParams.get('text')).toBe('Intro call');
    expect(url.searchParams.get('dates')).toBe(
      '20260901T090000Z/20260901T093000Z',
    );
  });

  it('percent-encodes special characters rather than escaping them', () => {
    const url = new URL(
      googleCalendarUrl({ ...BASE, title: 'Design, review & ship' }),
    );

    // URLSearchParams handles encoding; ICS-style escaping must not leak here.
    expect(url.searchParams.get('text')).toBe('Design, review & ship');
    expect(url.search).toContain('%26');
  });

  it('omits details and location when absent', () => {
    const url = new URL(googleCalendarUrl(BASE));

    expect(url.searchParams.has('details')).toBe(false);
    expect(url.searchParams.has('location')).toBe(false);
  });
});

describe('outlookCalendarUrl', () => {
  it('builds a compose deeplink with ISO timestamps', () => {
    const url = new URL(outlookCalendarUrl(BASE));

    expect(url.origin).toBe('https://outlook.live.com');
    expect(url.searchParams.get('rru')).toBe('addevent');
    expect(url.searchParams.get('subject')).toBe('Intro call');
    expect(url.searchParams.get('startdt')).toBe('2026-09-01T09:00:00.000Z');
    expect(url.searchParams.get('enddt')).toBe('2026-09-01T09:30:00.000Z');
  });
});
