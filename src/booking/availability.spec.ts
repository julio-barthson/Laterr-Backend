import { computeSlots, type SlotComputeInput } from './availability';

/** 09:00–17:00, Monday to Friday. */
const NINE_TO_FIVE = [1, 2, 3, 4, 5].map((weekday) => ({
  weekday,
  startMin: 9 * 60,
  endMin: 17 * 60,
}));

/** 2026-09-01 is a Tuesday; 2026-09-05 a Saturday, 2026-09-06 a Sunday. */
function input(overrides: Partial<SlotComputeInput> = {}): SlotComputeInput {
  return {
    hostTz: 'UTC',
    durationMin: 30,
    bufferBeforeMin: 0,
    bufferAfterMin: 0,
    minNoticeMin: 0,
    slotIncrementMin: 30,
    rules: NINE_TO_FIVE,
    overrides: [],
    bookings: [],
    from: new Date('2026-09-01T00:00:00Z'),
    to: new Date('2026-09-02T00:00:00Z'),
    now: new Date('2026-08-01T00:00:00Z'),
    ...overrides,
  };
}

const hhmm = (iso: string) => iso.slice(11, 16);

describe('computeSlots — basic grid', () => {
  it('fills a single day at the slot increment', () => {
    const slots = computeSlots(input());

    // 09:00 to 16:30 inclusive at 30-minute steps = 16 slots.
    expect(slots).toHaveLength(16);
    expect(hhmm(slots[0])).toBe('09:00');
    expect(hhmm(slots[slots.length - 1])).toBe('16:30');
  });

  it('never starts a slot that would end past the window', () => {
    const slots = computeSlots(
      input({ durationMin: 60, slotIncrementMin: 60 }),
    );

    // Last 60-minute slot must start at 16:00, not 17:00.
    expect(hhmm(slots[slots.length - 1])).toBe('16:00');
    expect(slots).toHaveLength(8);
  });

  it('lets the increment differ from the duration, producing overlaps', () => {
    const slots = computeSlots(
      input({ durationMin: 60, slotIncrementMin: 15 }),
    );

    expect(hhmm(slots[0])).toBe('09:00');
    expect(hhmm(slots[1])).toBe('09:15');
    expect(hhmm(slots[slots.length - 1])).toBe('16:00');
  });

  it('yields nothing on a weekday with no rule', () => {
    // Saturday.
    expect(
      computeSlots(
        input({
          from: new Date('2026-09-05T00:00:00Z'),
          to: new Date('2026-09-06T00:00:00Z'),
        }),
      ),
    ).toEqual([]);
  });

  it('yields nothing when the rule set is empty', () => {
    expect(computeSlots(input({ rules: [] }))).toEqual([]);
  });

  it('handles two windows on the same day', () => {
    const slots = computeSlots(
      input({
        rules: [
          { weekday: 2, startMin: 9 * 60, endMin: 10 * 60 },
          { weekday: 2, startMin: 14 * 60, endMin: 15 * 60 },
        ],
      }),
    );

    expect(slots.map(hhmm)).toEqual(['09:00', '09:30', '14:00', '14:30']);
  });
});

describe('computeSlots — minimum notice', () => {
  it('drops slots inside the notice period', () => {
    const slots = computeSlots(
      input({
        now: new Date('2026-09-01T09:00:00Z'),
        minNoticeMin: 120,
      }),
    );

    // Earliest bookable is 11:00.
    expect(hhmm(slots[0])).toBe('11:00');
  });

  it('drops the whole day when notice pushes past it', () => {
    expect(
      computeSlots(
        input({
          now: new Date('2026-09-01T00:00:00Z'),
          minNoticeMin: 48 * 60,
        }),
      ),
    ).toEqual([]);
  });

  it('treats a slot exactly at the boundary as bookable', () => {
    const slots = computeSlots(
      input({ now: new Date('2026-09-01T08:00:00Z'), minNoticeMin: 60 }),
    );

    expect(hhmm(slots[0])).toBe('09:00');
  });
});

describe('computeSlots — clashes and buffers', () => {
  it('removes a slot that overlaps an existing booking', () => {
    const slots = computeSlots(
      input({
        bookings: [
          {
            startsAt: '2026-09-01T10:00:00Z',
            endsAt: '2026-09-01T10:30:00Z',
          },
        ],
      }),
    );

    expect(slots.map(hhmm)).not.toContain('10:00');
    expect(slots.map(hhmm)).toContain('09:30');
    expect(slots.map(hhmm)).toContain('10:30');
  });

  it('treats back-to-back bookings as non-overlapping', () => {
    // A booking ending exactly at 10:00 must not block a 10:00 start.
    const slots = computeSlots(
      input({
        bookings: [
          {
            startsAt: '2026-09-01T09:30:00Z',
            endsAt: '2026-09-01T10:00:00Z',
          },
        ],
      }),
    );

    expect(slots.map(hhmm)).toContain('10:00');
    expect(slots.map(hhmm)).not.toContain('09:30');
  });

  it('widens an existing booking by the buffers', () => {
    const slots = computeSlots(
      input({
        bufferBeforeMin: 30,
        bufferAfterMin: 30,
        bookings: [
          {
            startsAt: '2026-09-01T12:00:00Z',
            endsAt: '2026-09-01T12:30:00Z',
          },
        ],
      }),
    ).map(hhmm);

    // Booking widened to 11:30–13:00 blocks 11:30, 12:00 and 12:30.
    expect(slots).not.toContain('11:30');
    expect(slots).not.toContain('12:00');
    expect(slots).not.toContain('12:30');
    expect(slots).toContain('11:00');
    expect(slots).toContain('13:00');
  });

  it('does not shorten the bookable window because of its own buffers', () => {
    // Buffers apply to existing bookings, not to candidate slots, so with no
    // bookings a large buffer must not reduce the grid at all.
    const withBuffers = computeSlots(
      input({ bufferBeforeMin: 60, bufferAfterMin: 60 }),
    );

    expect(withBuffers).toHaveLength(16);
  });
});

describe('computeSlots — date overrides', () => {
  it('closes a day entirely', () => {
    expect(
      computeSlots(
        input({
          overrides: [
            {
              theDate: '2026-09-01',
              isClosed: true,
              startMin: null,
              endMin: null,
            },
          ],
        }),
      ),
    ).toEqual([]);
  });

  it('replaces the weekly rule with custom hours', () => {
    const slots = computeSlots(
      input({
        overrides: [
          {
            theDate: '2026-09-01',
            isClosed: false,
            startMin: 13 * 60,
            endMin: 14 * 60,
          },
        ],
      }),
    );

    expect(slots.map(hhmm)).toEqual(['13:00', '13:30']);
  });

  it('ignores an open override missing a bound', () => {
    expect(
      computeSlots(
        input({
          overrides: [
            {
              theDate: '2026-09-01',
              isClosed: false,
              startMin: 540,
              endMin: null,
            },
          ],
        }),
      ),
    ).toEqual([]);
  });

  it('opens a day that has no weekly rule', () => {
    // Saturday, normally closed.
    const slots = computeSlots(
      input({
        from: new Date('2026-09-05T00:00:00Z'),
        to: new Date('2026-09-06T00:00:00Z'),
        overrides: [
          {
            theDate: '2026-09-05',
            isClosed: false,
            startMin: 10 * 60,
            endMin: 11 * 60,
          },
        ],
      }),
    );

    expect(slots.map(hhmm)).toEqual(['10:00', '10:30']);
  });
});

describe('computeSlots — window bounds', () => {
  it('excludes the `to` instant', () => {
    const slots = computeSlots(
      input({
        rules: [{ weekday: 2, startMin: 9 * 60, endMin: 17 * 60 }],
        from: new Date('2026-09-01T09:00:00Z'),
        to: new Date('2026-09-01T10:00:00Z'),
      }),
    );

    expect(slots.map(hhmm)).toEqual(['09:00', '09:30']);
  });

  it('spans multiple days and skips the weekend', () => {
    const slots = computeSlots(
      input({
        from: new Date('2026-09-04T00:00:00Z'), // Friday
        to: new Date('2026-09-08T00:00:00Z'), // to Monday exclusive
        slotIncrementMin: 240,
        durationMin: 60,
      }),
    );

    const days = [...new Set(slots.map((iso) => iso.slice(0, 10)))];

    // Friday and Monday only — Saturday and Sunday have no rules.
    expect(days).toEqual(['2026-09-04', '2026-09-07']);
  });
});

describe('computeSlots — host timezone', () => {
  it('interprets rule minutes in the host timezone, not UTC', () => {
    const slots = computeSlots(
      input({
        hostTz: 'America/New_York',
        rules: [{ weekday: 2, startMin: 9 * 60, endMin: 10 * 60 }],
        from: new Date('2026-09-01T00:00:00Z'),
        to: new Date('2026-09-03T00:00:00Z'),
      }),
    );

    // 09:00 EDT (UTC-4) is 13:00 UTC.
    expect(slots.map(hhmm)).toEqual(['13:00', '13:30']);
  });

  it('produces the configured wall-clock time across a DST change', () => {
    const before = computeSlots(
      input({
        hostTz: 'Europe/London',
        rules: [{ weekday: 4, startMin: 9 * 60, endMin: 10 * 60 }],
        from: new Date('2026-10-22T00:00:00Z'), // Thursday, BST
        to: new Date('2026-10-23T00:00:00Z'),
      }),
    );

    const after = computeSlots(
      input({
        hostTz: 'Europe/London',
        rules: [{ weekday: 4, startMin: 9 * 60, endMin: 10 * 60 }],
        from: new Date('2026-10-29T00:00:00Z'), // Thursday, GMT
        to: new Date('2026-10-30T00:00:00Z'),
      }),
    );

    // Same 09:00 local both weeks, but a different UTC instant either side of
    // the 2026-10-25 transition. A naive fixed-offset implementation would
    // return the same UTC time twice.
    expect(hhmm(before[0])).toBe('08:00');
    expect(hhmm(after[0])).toBe('09:00');
  });

  it('walks days by local midnight, not by fixed 24-hour steps', () => {
    // The 2026-10-25 fall-back day is 25 hours long in London. Stepping a flat
    // 24 hours from local midnight would land at 23:00 the same day and revisit
    // it, duplicating slots.
    const slots = computeSlots(
      input({
        hostTz: 'Europe/London',
        rules: [0, 1].map((weekday) => ({
          weekday,
          startMin: 9 * 60,
          endMin: 10 * 60,
        })),
        from: new Date('2026-10-25T00:00:00Z'), // Sunday
        to: new Date('2026-10-27T00:00:00Z'), // to Tuesday exclusive
      }),
    );

    const days = slots.map((iso) => iso.slice(0, 10));

    expect(days).toEqual([
      '2026-10-25',
      '2026-10-25',
      '2026-10-26',
      '2026-10-26',
    ]);
    expect(new Set(slots).size).toBe(slots.length);
  });
});
