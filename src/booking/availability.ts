import { utcToZonedParts, zonedTimeToUtc } from './tz';

/**
 * Slot computation, ported from the Lovable build's `src/lib/availability.ts`.
 *
 * Pure and dependency-free on purpose: this is the most error-prone logic in
 * the product, so it is unit-testable without a database, a request, or a
 * clock. `now` is injectable for exactly that reason.
 */

export interface AvailabilityRule {
  /** 0 = Sunday .. 6 = Saturday. */
  weekday: number;
  /** Minutes from local midnight. */
  startMin: number;
  endMin: number;
}

export interface DateOverride {
  /** YYYY-MM-DD in the host's timezone. */
  theDate: string;
  isClosed: boolean;
  startMin: number | null;
  endMin: number | null;
}

export interface ExistingBooking {
  startsAt: string | Date;
  endsAt: string | Date;
}

export interface SlotComputeInput {
  hostTz: string;
  durationMin: number;
  bufferBeforeMin: number;
  bufferAfterMin: number;
  minNoticeMin: number;
  slotIncrementMin: number;
  rules: AvailabilityRule[];
  overrides: DateOverride[];
  /**
   * Bookings that block unconditionally — everything on the host's calendar
   * that is not this event type.
   */
  bookings: ExistingBooking[];
  /**
   * Bookings for the event type being computed.
   *
   * Kept separate because they behave differently: invitees booking the *same
   * start* share one session and consume a seat, while a booking at any other
   * start still blocks, since the host cannot run two sessions at once.
   */
  sameEventBookings?: ExistingBooking[];
  /** Seats per session. 1 is an ordinary one-to-one event type. */
  capacity?: number;
  /**
   * Busy intervals from the host's connected external calendars.
   *
   * Blocks exactly like a booking, buffers included: a host who wants fifteen
   * minutes after a Laterr meeting wants it after a Google one too. Empty when
   * no calendar is connected, which is the common case.
   */
  externalBusy?: Array<{ start: Date; end: Date }>;
  /** Window start, UTC, inclusive. */
  from: Date;
  /** Window end, UTC, exclusive. */
  to: Date;
  /** Injectable clock. Defaults to now. */
  now?: Date;
}

/** Hard ceiling on the day walk, guarding against a pathological tz loop. */
const MAX_DAYS = 400;

function ymd(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Walk calendar days in the host's timezone between two UTC instants. */
function* iterDatesInTz(from: Date, to: Date, tz: string) {
  const start = utcToZonedParts(from, tz);
  let cursor = zonedTimeToUtc(start.year, start.month, start.day, 0, 0, tz);
  const end = to.getTime();
  let guard = 0;

  while (cursor.getTime() < end && guard < MAX_DAYS) {
    guard += 1;
    const parts = utcToZonedParts(cursor, tz);
    yield parts;

    // Advance 25 hours then snap back to local midnight. Adding exactly 24
    // would drift on DST transition days — a 23-hour day would skip forward
    // and a 25-hour day would repeat.
    const next = new Date(cursor.getTime() + 25 * 60 * 60 * 1000);
    const nextParts = utcToZonedParts(next, tz);
    cursor = zonedTimeToUtc(
      nextParts.year,
      nextParts.month,
      nextParts.day,
      0,
      0,
      tz,
    );
  }
}

/**
 * Bookable slot start times as UTC ISO strings.
 *
 * Buffers are applied to *existing bookings* rather than to candidate slots:
 * each booking is widened by bufferBefore/bufferAfter, and a candidate is
 * dropped if it overlaps a widened interval. A slot is therefore never rejected
 * for its own buffers running past the end of an availability window.
 */
export function computeSlots(input: SlotComputeInput): string[] {
  const {
    hostTz,
    durationMin,
    bufferBeforeMin,
    bufferAfterMin,
    minNoticeMin,
    slotIncrementMin,
    rules,
    overrides,
    bookings,
    from,
    to,
  } = input;

  const now = input.now ?? new Date();
  const earliest = now.getTime() + minNoticeMin * 60_000;
  const capacity = Math.max(1, input.capacity ?? 1);
  const sameEvent = input.sameEventBookings ?? [];

  // Seats already taken, keyed by the exact start instant of the session.
  const seatsByStart = new Map<number, number>();
  for (const booking of sameEvent) {
    const startMs = new Date(booking.startsAt).getTime();
    seatsByStart.set(startMs, (seatsByStart.get(startMs) ?? 0) + 1);
  }

  // Sibling sessions of this same event type, widened by the buffers. The raw
  // start is carried alongside so a candidate can recognise its own session and
  // not treat it as a conflict.
  const siblings = sameEvent.map((booking) => {
    const rawStart = new Date(booking.startsAt).getTime();
    return {
      rawStart,
      start: rawStart - bufferBeforeMin * 60_000,
      end: new Date(booking.endsAt).getTime() + bufferAfterMin * 60_000,
    };
  });

  const overridesByDate = new Map<string, DateOverride>();
  for (const override of overrides) {
    overridesByDate.set(override.theDate, override);
  }

  const rulesByWeekday = new Map<number, AvailabilityRule[]>();
  for (const rule of rules) {
    const list = rulesByWeekday.get(rule.weekday) ?? [];
    list.push(rule);
    rulesByWeekday.set(rule.weekday, list);
  }

  const busy = [
    ...bookings.map((booking) => ({
      startsAt: booking.startsAt,
      endsAt: booking.endsAt,
    })),
    // External commitments are indistinguishable from a booking as far as the
    // grid is concerned — both simply mean the host is occupied.
    ...(input.externalBusy ?? []).map((interval) => ({
      startsAt: interval.start,
      endsAt: interval.end,
    })),
  ].map((interval) => {
    const start =
      new Date(interval.startsAt).getTime() - bufferBeforeMin * 60_000;
    const end = new Date(interval.endsAt).getTime() + bufferAfterMin * 60_000;
    return [start, end] as const;
  });

  const slots: string[] = [];

  for (const day of iterDatesInTz(from, to, hostTz)) {
    const dateKey = ymd(day.year, day.month, day.day);
    const override = overridesByDate.get(dateKey);

    let windows: Array<[number, number]>;

    if (override) {
      // A closed day, or an "open" day missing either bound, yields nothing.
      if (override.isClosed) continue;
      if (override.startMin === null || override.endMin === null) continue;
      windows = [[override.startMin, override.endMin]];
    } else {
      const weekdayRules = rulesByWeekday.get(day.weekday) ?? [];
      if (weekdayRules.length === 0) continue;
      windows = weekdayRules.map((rule) => [rule.startMin, rule.endMin]);
    }

    for (const [windowStart, windowEnd] of windows) {
      for (
        let minute = windowStart;
        minute + durationMin <= windowEnd;
        minute += slotIncrementMin
      ) {
        const startUtc = zonedTimeToUtc(
          day.year,
          day.month,
          day.day,
          Math.floor(minute / 60),
          minute % 60,
          hostTz,
        );

        const startMs = startUtc.getTime();

        if (startMs < earliest) continue;
        if (startMs < from.getTime() || startMs >= to.getTime()) continue;

        const endMs = startMs + durationMin * 60_000;

        const clashes = busy.some(
          ([busyStart, busyEnd]) => startMs < busyEnd && endMs > busyStart,
        );

        if (clashes) continue;

        // This session is already full. At capacity 1 the first booking fills
        // it, which is the one-to-one behaviour.
        if ((seatsByStart.get(startMs) ?? 0) >= capacity) continue;

        // A session of this event type at a *different* start still occupies
        // the host, so overlapping it is not bookable at any capacity.
        const overlapsSibling = siblings.some(
          (sibling) =>
            sibling.rawStart !== startMs &&
            startMs < sibling.end &&
            endMs > sibling.start,
        );

        if (overlapsSibling) continue;

        slots.push(startUtc.toISOString());
      }
    }
  }

  return slots;
}
