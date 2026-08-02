import { ScheduleCategory } from '../generated/prisma/enums';
import {
  ASSUMED_DURATION_MINUTES,
  CHECK_IN_DELAY_MINUTES,
  checkInDueAt,
  effectiveEnd,
  isCheckInDue,
  sweepWindow,
} from './checkin-timing';

const ENDS = new Date('2026-09-01T10:00:00Z');
const STARTS = new Date('2026-09-01T09:00:00Z');

function schedule(
  category: ScheduleCategory,
  endsAt: Date | null = ENDS,
): { category: ScheduleCategory; startsAt: Date; endsAt: Date | null } {
  return { category, startsAt: STARTS, endsAt };
}

/** Minutes after ENDS, as a clock. */
const after = (minutes: number) => new Date(ENDS.getTime() + minutes * 60_000);

describe('checkInDueAt', () => {
  // The three delays the PRD states verbatim.
  it.each([
    [ScheduleCategory.meeting, 10],
    [ScheduleCategory.sports, 15],
    [ScheduleCategory.flight, 45],
  ])('schedules %s at +%i minutes', (category, delay) => {
    expect(checkInDueAt(schedule(category)).toISOString()).toBe(
      after(delay).toISOString(),
    );
  });

  it('measures from the assumed end when endsAt is null', () => {
    const open = schedule(ScheduleCategory.meeting, null);

    expect(effectiveEnd(open).toISOString()).toBe(
      new Date(
        STARTS.getTime() + ASSUMED_DURATION_MINUTES * 60_000,
      ).toISOString(),
    );

    // 09:00 + 60 assumed + 10 delay = 10:10.
    expect(checkInDueAt(open).toISOString()).toBe(
      new Date('2026-09-01T10:10:00Z').toISOString(),
    );
  });

  it('covers every category, so no schedule can miss a delay', () => {
    for (const category of Object.values(ScheduleCategory)) {
      expect(CHECK_IN_DELAY_MINUTES[category]).toBeGreaterThan(0);
    }
  });
});

describe('isCheckInDue', () => {
  const meeting = schedule(ScheduleCategory.meeting);

  it('is not due before the delay has elapsed', () => {
    expect(isCheckInDue(meeting, after(9), 1440)).toBe(false);
  });

  it('is due exactly on the boundary', () => {
    expect(isCheckInDue(meeting, after(10), 1440)).toBe(true);
  });

  it('stays due through the age window', () => {
    expect(isCheckInDue(meeting, after(600), 1440)).toBe(true);
  });

  it('lapses once older than the age floor', () => {
    // Due at +10; a 60-minute floor means it stops being eligible at +70.
    expect(isCheckInDue(meeting, after(69), 60)).toBe(true);
    expect(isCheckInDue(meeting, after(71), 60)).toBe(false);
  });

  it('never greets an event that has not finished', () => {
    expect(isCheckInDue(meeting, new Date('2026-09-01T09:30:00Z'), 1440)).toBe(
      false,
    );
  });
});

describe('sweepWindow', () => {
  const NOW = new Date('2026-09-01T12:00:00Z');

  it('reaches back past the age floor by the slowest delay', () => {
    const { endedAfter, endedBefore } = sweepWindow(NOW, 60);

    // 60 floor + the slowest delay, which is the 60 shared by payment and task
    // rather than the flight's 45.
    expect(endedAfter.toISOString()).toBe('2026-09-01T10:00:00.000Z');
    expect(endedBefore.toISOString()).toBe(NOW.toISOString());
  });

  /**
   * The window is deliberately a superset of what is due — it is a coarse SQL
   * filter and `isCheckInDue` makes the real decision. The property that must
   * hold is the one-directional one: nothing that IS due may fall outside it.
   */
  it('never excludes a schedule that is still due, in any category', () => {
    const maxAge = 60;
    const { endedAfter, endedBefore } = sweepWindow(NOW, maxAge);

    for (const category of Object.values(ScheduleCategory)) {
      // The oldest schedule still inside the age floor: due exactly maxAge ago.
      const endsAt = new Date(
        NOW.getTime() - (maxAge + CHECK_IN_DELAY_MINUTES[category]) * 60_000,
      );
      const oldest = { category, startsAt: endsAt, endsAt };

      expect(isCheckInDue(oldest, NOW, maxAge)).toBe(true);
      expect(endsAt.getTime()).toBeGreaterThanOrEqual(endedAfter.getTime());
      expect(endsAt.getTime()).toBeLessThan(endedBefore.getTime());
    }
  });
});
