import { getTzOffsetMs, utcToZonedParts, zonedTimeToUtc } from './tz';

const HOUR = 60 * 60 * 1000;

describe('getTzOffsetMs', () => {
  it('is zero for UTC', () => {
    expect(getTzOffsetMs(new Date('2026-06-15T12:00:00Z'), 'UTC')).toBe(0);
  });

  it('tracks British Summer Time', () => {
    // January: GMT, no offset. July: BST, one hour ahead.
    expect(
      getTzOffsetMs(new Date('2026-01-15T12:00:00Z'), 'Europe/London'),
    ).toBe(0);
    expect(
      getTzOffsetMs(new Date('2026-07-15T12:00:00Z'), 'Europe/London'),
    ).toBe(HOUR);
  });

  it('is negative west of UTC', () => {
    // New York is UTC-5 in winter, UTC-4 in summer.
    expect(
      getTzOffsetMs(new Date('2026-01-15T12:00:00Z'), 'America/New_York'),
    ).toBe(-5 * HOUR);
    expect(
      getTzOffsetMs(new Date('2026-07-15T12:00:00Z'), 'America/New_York'),
    ).toBe(-4 * HOUR);
  });

  it('handles a half-hour zone', () => {
    expect(
      getTzOffsetMs(new Date('2026-06-15T12:00:00Z'), 'Asia/Kolkata'),
    ).toBe(5.5 * HOUR);
  });
});

describe('zonedTimeToUtc', () => {
  it('round-trips through utcToZonedParts', () => {
    const zones = [
      'UTC',
      'Europe/London',
      'America/New_York',
      'Asia/Tokyo',
      'Africa/Lagos',
    ];

    for (const tz of zones) {
      const utc = zonedTimeToUtc(2026, 9, 1, 14, 30, tz);
      const parts = utcToZonedParts(utc, tz);

      expect({ tz, ...parts }).toEqual({
        tz,
        year: 2026,
        month: 9,
        day: 1,
        hour: 14,
        minute: 30,
        weekday: 2, // 2026-09-01 is a Tuesday
      });
    }
  });

  it('maps a London summer wall clock back an hour', () => {
    // 09:00 BST is 08:00 UTC.
    expect(
      zonedTimeToUtc(2026, 7, 15, 9, 0, 'Europe/London').toISOString(),
    ).toBe('2026-07-15T08:00:00.000Z');
  });

  it('maps a London winter wall clock unchanged', () => {
    expect(
      zonedTimeToUtc(2026, 1, 15, 9, 0, 'Europe/London').toISOString(),
    ).toBe('2026-01-15T09:00:00.000Z');
  });

  it('crosses the date line correctly for Tokyo', () => {
    // 2026-09-01 08:00 JST is 2026-08-31 23:00 UTC.
    expect(zonedTimeToUtc(2026, 9, 1, 8, 0, 'Asia/Tokyo').toISOString()).toBe(
      '2026-08-31T23:00:00.000Z',
    );
  });
});

describe('DST transitions', () => {
  // Europe/London springs forward at 2026-03-29 01:00 UTC: local 01:00 -> 02:00.
  // Local times in [01:00, 02:00) do not exist that day.
  //
  // These two tests pin down real behaviour rather than assert what would be
  // ideal. Offset resolution is single-pass — the offset is sampled at the
  // *naive* UTC interpretation of the wall clock, which on a transition day is
  // already on the far side of the jump.
  it('shifts a nonexistent spring-forward local time an hour earlier', () => {
    const result = zonedTimeToUtc(2026, 3, 29, 1, 30, 'Europe/London');

    expect(Number.isNaN(result.getTime())).toBe(false);

    // The offset is sampled at 01:30 UTC, by which point London is BST (+1),
    // so 01:30 - 1h = 00:30 UTC, which reads as 00:30 GMT locally. The
    // requested time does not exist, so no exact answer is available; the
    // effect is that such a slot lands an hour before its nominal time.
    expect(result.toISOString()).toBe('2026-03-29T00:30:00.000Z');
    expect(utcToZonedParts(result, 'Europe/London').hour).toBe(0);
  });

  // Europe/London falls back at 2026-10-25 01:00 UTC: local 02:00 -> 01:00.
  // Local times in [01:00, 02:00) occur twice.
  it('resolves an ambiguous fall-back local time to the second occurrence', () => {
    const result = zonedTimeToUtc(2026, 10, 25, 1, 30, 'Europe/London');

    // Offset sampled at 01:30 UTC, already back on GMT (+0), so the result is
    // 01:30 UTC — the later of the two 01:30 local instants.
    expect(result.toISOString()).toBe('2026-10-25T01:30:00.000Z');
    expect(utcToZonedParts(result, 'Europe/London').hour).toBe(1);
  });

  /**
   * The case that actually matters: a normal working window on a DST day. Both
   * transitions happen around 01:00, so business-hours slots are unaffected and
   * must map to exactly the wall-clock time the host configured.
   */
  it('keeps business-hours slots exact on both transition days', () => {
    const springForward = zonedTimeToUtc(2026, 3, 29, 9, 0, 'Europe/London');
    expect(springForward.toISOString()).toBe('2026-03-29T08:00:00.000Z');
    expect(utcToZonedParts(springForward, 'Europe/London').hour).toBe(9);

    const fallBack = zonedTimeToUtc(2026, 10, 25, 9, 0, 'Europe/London');
    expect(fallBack.toISOString()).toBe('2026-10-25T09:00:00.000Z');
    expect(utcToZonedParts(fallBack, 'Europe/London').hour).toBe(9);
  });

  it('keeps offsets correct on either side of a transition', () => {
    expect(
      getTzOffsetMs(new Date('2026-03-29T00:59:00Z'), 'Europe/London'),
    ).toBe(0);
    expect(
      getTzOffsetMs(new Date('2026-03-29T01:01:00Z'), 'Europe/London'),
    ).toBe(HOUR);
  });
});

describe('utcToZonedParts', () => {
  it('reports weekday as 0=Sunday', () => {
    // 2026-09-06 is a Sunday.
    expect(
      utcToZonedParts(new Date('2026-09-06T12:00:00Z'), 'UTC').weekday,
    ).toBe(0);
    expect(
      utcToZonedParts(new Date('2026-09-07T12:00:00Z'), 'UTC').weekday,
    ).toBe(1);
    expect(
      utcToZonedParts(new Date('2026-09-12T12:00:00Z'), 'UTC').weekday,
    ).toBe(6);
  });

  it('normalises hour 24 to 0 at midnight', () => {
    expect(utcToZonedParts(new Date('2026-09-01T00:00:00Z'), 'UTC').hour).toBe(
      0,
    );
  });

  it('reports the local date, not the UTC date', () => {
    // 2026-09-01 23:00 UTC is already 2026-09-02 08:00 in Tokyo.
    const parts = utcToZonedParts(
      new Date('2026-09-01T23:00:00Z'),
      'Asia/Tokyo',
    );

    expect(parts.day).toBe(2);
    expect(parts.hour).toBe(8);
  });
});
