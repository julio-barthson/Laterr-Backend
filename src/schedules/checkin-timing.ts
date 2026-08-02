import { ScheduleCategory } from '../generated/prisma/enums';

/**
 * When the post-event check-in is due, per category.
 *
 * The three the PRD specifies verbatim: a meeting is greeted 10 minutes after
 * it ends, a match 15, a flight 45 after the estimated arrival. The remaining
 * two categories are not in the PRD — a payment and a task have no "how did it
 * go", so they are given a longer, gentler delay and phrased by the model as a
 * nudge rather than a debrief.
 *
 * Pure so the arithmetic is testable without a clock or a database.
 */
export const CHECK_IN_DELAY_MINUTES: Record<ScheduleCategory, number> = {
  [ScheduleCategory.meeting]: 10,
  [ScheduleCategory.sports]: 15,
  [ScheduleCategory.flight]: 45,
  [ScheduleCategory.payment]: 60,
  [ScheduleCategory.task]: 60,
};

/**
 * Assumed length of an event with no explicit end.
 *
 * `endsAt` is nullable, and without a fallback every open-ended schedule would
 * look finished the instant it started — a "hope the meeting went well" arriving
 * ten minutes into the meeting.
 */
export const ASSUMED_DURATION_MINUTES = 60;

export interface CheckInCandidate {
  category: ScheduleCategory;
  startsAt: Date;
  endsAt: Date | null;
}

/** When the event is treated as over. */
export function effectiveEnd(schedule: CheckInCandidate): Date {
  return (
    schedule.endsAt ??
    new Date(schedule.startsAt.getTime() + ASSUMED_DURATION_MINUTES * 60_000)
  );
}

/** The instant a check-in for this schedule becomes due. */
export function checkInDueAt(schedule: CheckInCandidate): Date {
  const delay = CHECK_IN_DELAY_MINUTES[schedule.category];

  return new Date(effectiveEnd(schedule).getTime() + delay * 60_000);
}

/**
 * Whether a check-in should go out now.
 *
 * `maxAgeMinutes` is the floor: a schedule that ended long before the feature
 * was switched on is passed over rather than greeted late, so enabling it on an
 * existing database does not produce a backlog of stale messages.
 */
export function isCheckInDue(
  schedule: CheckInCandidate,
  now: Date,
  maxAgeMinutes: number,
): boolean {
  const dueAt = checkInDueAt(schedule).getTime();

  if (dueAt > now.getTime()) return false;

  return dueAt >= now.getTime() - maxAgeMinutes * 60_000;
}

/** The widest end-time window worth querying, given the longest delay. */
export function sweepWindow(
  now: Date,
  maxAgeMinutes: number,
): { endedAfter: Date; endedBefore: Date } {
  const longestDelay = Math.max(...Object.values(CHECK_IN_DELAY_MINUTES));

  return {
    // Reach back far enough to cover the age floor plus the slowest category,
    // then let isCheckInDue make the per-row decision.
    endedAfter: new Date(
      now.getTime() - (maxAgeMinutes + longestDelay) * 60_000,
    ),
    endedBefore: now,
  };
}
