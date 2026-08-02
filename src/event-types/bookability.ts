/**
 * Cross-field checks that decide whether an event type can ever produce a slot.
 *
 * Every field on CreateEventTypeDto is individually in range and still the
 * event can be unbookable, because the settings interact: a 17-hour meeting is
 * a legal duration but cannot fit a 9–5 day, and 4 days of minimum notice is a
 * legal notice but sits past a 1-day rolling window. `computeSlots` then
 * returns an empty array and the booking page renders a calendar with every
 * date disabled — indistinguishable, to the host, from a broken page.
 *
 * Pure and free of Nest so the arithmetic is unit-testable on its own.
 */

const MINUTES_PER_DAY = 24 * 60;

export interface BookabilitySettings {
  durationMinutes: number;
  minNoticeMin: number;
  rollingDays: number;
  slotIncrementMin: number;
}

/** Longest single availability window across a rule set, in minutes. */
export function longestWindowMin(
  rules: Array<{ startMin: number; endMin: number }>,
): number {
  return rules.reduce(
    (longest, rule) => Math.max(longest, rule.endMin - rule.startMin),
    0,
  );
}

/**
 * Reasons this event type can never yield a slot, as host-readable sentences.
 *
 * `windowMin` is the host's longest availability window, or null when they have
 * no schedule yet — in that case the duration check is skipped rather than
 * guessed at, since the schedule is created lazily on first visit to the
 * availability page and would otherwise reject events set up before it.
 */
export function bookabilityProblems(
  settings: BookabilitySettings,
  windowMin: number | null,
): string[] {
  const problems: string[] = [];

  const { durationMinutes, minNoticeMin, rollingDays, slotIncrementMin } =
    settings;

  // The rolling window is measured from now, and minimum notice pushes the
  // earliest bookable instant forward from the same origin. Notice at or beyond
  // the window leaves nothing in between.
  if (minNoticeMin >= rollingDays * MINUTES_PER_DAY) {
    problems.push(
      `Minimum notice (${formatMinutes(minNoticeMin)}) is longer than how far ahead people can book (${rollingDays} ${rollingDays === 1 ? 'day' : 'days'}), so every time is ruled out. Lower the notice or raise the booking window.`,
    );
  }

  if (windowMin !== null && durationMinutes > windowMin) {
    problems.push(
      windowMin === 0
        ? `Your availability has no open hours, so a ${formatMinutes(durationMinutes)} meeting has nowhere to go. Add hours on the Availability page.`
        : `This event is ${formatMinutes(durationMinutes)} long but your longest available block is ${formatMinutes(windowMin)}, so it never fits. Shorten the event or widen your availability.`,
    );
  }

  // Not fatal on its own — the first slot of each window still lands — but the
  // host almost certainly meant the increment to step *within* the window.
  if (slotIncrementMin > MINUTES_PER_DAY) {
    problems.push('The time increment cannot be longer than a day.');
  }

  return problems;
}

function formatMinutes(total: number): string {
  if (total < 60) return `${total} min`;

  const days = Math.floor(total / MINUTES_PER_DAY);
  const hours = Math.floor((total % MINUTES_PER_DAY) / 60);
  const minutes = total % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days} ${days === 1 ? 'day' : 'days'}`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);

  return parts.join(' ');
}
