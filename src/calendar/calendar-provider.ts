/**
 * What Laterr needs from an external calendar, and nothing more.
 *
 * Deliberately narrow: read busy intervals for a window. No event bodies, no
 * attendees, no titles. The booking page only has to know *that* the host is
 * occupied, and not asking for the rest means a compromised connection leaks
 * far less than a full calendar read would.
 */

export interface BusyInterval {
  start: Date;
  end: Date;
}

/** The credential material a provider needs, already decrypted. */
export interface ProviderCredentials {
  accessToken: string;
  calendarIds: string[];
}

/**
 * Raised when the provider rejected the credential rather than failing
 * transiently. The caller marks the connection broken instead of retrying.
 */
export class CalendarAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CalendarAuthError';
  }
}

export interface CalendarBusyProvider {
  /** Busy intervals overlapping [from, to). */
  fetchBusy(
    credentials: ProviderCredentials,
    from: Date,
    to: Date,
  ): Promise<BusyInterval[]>;
}

/**
 * Merge overlapping and touching intervals.
 *
 * Several calendars routinely report the same commitment, and a provider may
 * return adjacent blocks for one long meeting. Collapsing them keeps the slot
 * engine's per-candidate scan short and makes the output easy to reason about
 * in tests.
 */
export function mergeBusy(intervals: BusyInterval[]): BusyInterval[] {
  if (intervals.length === 0) return [];

  const sorted = [...intervals].sort(
    (a, b) => a.start.getTime() - b.start.getTime(),
  );

  const merged: BusyInterval[] = [sorted[0]];

  for (const current of sorted.slice(1)) {
    const last = merged[merged.length - 1];

    if (current.start.getTime() <= last.end.getTime()) {
      if (current.end.getTime() > last.end.getTime()) {
        last.end = current.end;
      }
      continue;
    }

    merged.push({ start: current.start, end: current.end });
  }

  return merged;
}
