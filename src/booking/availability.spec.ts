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

describe('computeSlots — group capacity', () => {
  /** Two invitees already on the 09:00 session of the event being computed. */
  const twoAtNine = [
    {
      startsAt: '2026-09-01T09:00:00Z',
      endsAt: '2026-09-01T09:30:00Z',
    },
    {
      startsAt: '2026-09-01T09:00:00Z',
      endsAt: '2026-09-01T09:30:00Z',
    },
  ];

  it('keeps a group slot open while seats remain', () => {
    const slots = computeSlots(
      input({ capacity: 5, sameEventBookings: twoAtNine }),
    );

    expect(slots.map(hhmm)).toContain('09:00');
  });

  it('drops the slot once the session is full', () => {
    const slots = computeSlots(
      input({ capacity: 2, sameEventBookings: twoAtNine }),
    );

    expect(slots.map(hhmm)).not.toContain('09:00');
    // The rest of the day is untouched — only that one session filled up.
    expect(slots.map(hhmm)).toContain('09:30');
  });

  it('treats capacity 1 exactly as a one-to-one booking', () => {
    const slots = computeSlots(
      input({
        capacity: 1,
        sameEventBookings: [twoAtNine[0]],
      }),
    );

    expect(slots.map(hhmm)).not.toContain('09:00');
    expect(slots.map(hhmm)).toContain('09:30');
  });

  it('defaults to one seat when capacity is not given', () => {
    const slots = computeSlots(input({ sameEventBookings: [twoAtNine[0]] }));

    expect(slots.map(hhmm)).not.toContain('09:00');
  });

  it('blocks a candidate overlapping a session at a different start', () => {
    // A 60-minute event stepping every 30: 08:30 would run into the 09:00
    // session, and the host cannot hold two sessions at once.
    const slots = computeSlots(
      input({
        durationMin: 60,
        slotIncrementMin: 30,
        capacity: 5,
        sameEventBookings: [
          { startsAt: '2026-09-01T09:00:00Z', endsAt: '2026-09-01T10:00:00Z' },
        ],
      }),
    );

    expect(slots.map(hhmm)).not.toContain('08:30');
    expect(slots.map(hhmm)).toContain('09:00');
    expect(slots.map(hhmm)).not.toContain('09:30');
  });

  it('still blocks on another event type at the same instant', () => {
    // Capacity governs seats within one event type, never the host's calendar.
    const slots = computeSlots(
      input({
        capacity: 5,
        bookings: [
          { startsAt: '2026-09-01T09:00:00Z', endsAt: '2026-09-01T09:30:00Z' },
        ],
      }),
    );

    expect(slots.map(hhmm)).not.toContain('09:00');
  });

  it('applies buffers to a sibling session but not to its own seatmates', () => {
    const slots = computeSlots(
      input({
        capacity: 5,
        bufferBeforeMin: 15,
        bufferAfterMin: 15,
        sameEventBookings: twoAtNine,
      }),
    );

    // Its own 09:00 session is still joinable despite the 15-minute buffers…
    expect(slots.map(hhmm)).toContain('09:00');
    // …while the slots the buffers cover on either side are not.
    expect(slots.map(hhmm)).not.toContain('08:30');
    expect(slots.map(hhmm)).not.toContain('09:30');
  });
});

describe('computeSlots — external calendar busy', () => {
  const busy = (from: string, to: string) => ({
    start: new Date(`2026-09-01T${from}:00Z`),
    end: new Date(`2026-09-01T${to}:00Z`),
  });

  it('removes slots the host is externally committed to', () => {
    const slots = computeSlots(
      input({ externalBusy: [busy('10:00', '11:00')] }),
    );

    expect(slots.map(hhmm)).not.toContain('10:00');
    expect(slots.map(hhmm)).not.toContain('10:30');
    expect(slots.map(hhmm)).toContain('09:00');
    expect(slots.map(hhmm)).toContain('11:00');
  });

  it('changes nothing when no calendar is connected', () => {
    expect(computeSlots(input({ externalBusy: [] }))).toEqual(
      computeSlots(input()),
    );
  });

  it('applies the event buffers to external commitments too', () => {
    // A host wanting 15 minutes after a Laterr meeting wants it after a Google
    // one as well, so the buffer widens external busy the same way.
    const slots = computeSlots(
      input({
        bufferBeforeMin: 15,
        bufferAfterMin: 15,
        externalBusy: [busy('10:00', '11:00')],
      }),
    );

    expect(slots.map(hhmm)).not.toContain('09:30');
    expect(slots.map(hhmm)).not.toContain('11:00');
    expect(slots.map(hhmm)).toContain('09:00');
    expect(slots.map(hhmm)).toContain('11:30');
  });

  it('blocks a group session the host is externally busy for', () => {
    // Capacity governs seats within the event type; it never overrides the
    // host being genuinely occupied elsewhere.
    const slots = computeSlots(
      input({ capacity: 10, externalBusy: [busy('09:00', '09:30')] }),
    );

    expect(slots.map(hhmm)).not.toContain('09:00');
  });

  it('drops an all-day external block entirely', () => {
    const slots = computeSlots(
      input({ externalBusy: [busy('00:00', '23:59')] }),
    );

    expect(slots).toHaveLength(0);
  });

  it('combines external busy with existing bookings', () => {
    const slots = computeSlots(
      input({
        bookings: [
          { startsAt: '2026-09-01T09:00:00Z', endsAt: '2026-09-01T09:30:00Z' },
        ],
        externalBusy: [busy('10:00', '10:30')],
      }),
    );

    expect(slots.map(hhmm)).not.toContain('09:00');
    expect(slots.map(hhmm)).not.toContain('10:00');
    expect(slots.map(hhmm)).toContain('09:30');
  });
});
