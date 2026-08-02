import {
  bookabilityProblems,
  longestWindowMin,
  type BookabilitySettings,
} from './bookability';

/** 09:00–17:00, Monday to Friday — the seeded default schedule. */
const NINE_TO_FIVE = [1, 2, 3, 4, 5].map((weekday) => ({
  weekday,
  startMin: 9 * 60,
  endMin: 17 * 60,
}));

function settings(
  overrides: Partial<BookabilitySettings> = {},
): BookabilitySettings {
  return {
    durationMinutes: 30,
    minNoticeMin: 60,
    rollingDays: 60,
    slotIncrementMin: 15,
    ...overrides,
  };
}

describe('longestWindowMin', () => {
  it('measures the longest single window', () => {
    expect(longestWindowMin(NINE_TO_FIVE)).toBe(480);
  });

  it('is zero for an empty rule set', () => {
    expect(longestWindowMin([])).toBe(0);
  });

  it('takes the longest, not the first or the sum', () => {
    expect(
      longestWindowMin([
        { startMin: 540, endMin: 600 },
        { startMin: 720, endMin: 1020 },
      ]),
    ).toBe(300);
  });
});

describe('bookabilityProblems', () => {
  it('passes a sane event against a 9–5 schedule', () => {
    expect(bookabilityProblems(settings(), 480)).toEqual([]);
  });

  it('rejects a duration longer than the longest window', () => {
    // The real case: a 1055-minute event against a 480-minute day.
    const problems = bookabilityProblems(
      settings({ durationMinutes: 1055 }),
      480,
    );

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('never fits');
  });

  it('allows a duration exactly filling the window', () => {
    expect(
      bookabilityProblems(settings({ durationMinutes: 480 }), 480),
    ).toEqual([]);
  });

  it('rejects minimum notice at or beyond the rolling window', () => {
    const problems = bookabilityProblems(
      settings({ minNoticeMin: 5463, rollingDays: 1 }),
      480,
    );

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('Minimum notice');
  });

  it('treats notice equal to the window as unbookable', () => {
    // 1440 minutes of notice on a 1-day window leaves a zero-width range.
    expect(
      bookabilityProblems(
        settings({ minNoticeMin: 1440, rollingDays: 1 }),
        480,
      ),
    ).toHaveLength(1);
  });

  it('accepts notice one minute inside the window', () => {
    expect(
      bookabilityProblems(
        settings({ minNoticeMin: 1439, rollingDays: 1 }),
        480,
      ),
    ).toEqual([]);
  });

  it('reports both problems at once', () => {
    expect(
      bookabilityProblems(
        settings({ durationMinutes: 1055, minNoticeMin: 5463, rollingDays: 1 }),
        480,
      ),
    ).toHaveLength(2);
  });

  it('points at the availability page when there are no open hours', () => {
    const problems = bookabilityProblems(settings(), 0);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('Availability page');
  });

  it('skips the duration check when the host has no schedule yet', () => {
    // Null, not zero: the schedule is created lazily, and an event set up
    // before that first visit must not be rejected for it.
    expect(
      bookabilityProblems(settings({ durationMinutes: 1440 }), null),
    ).toEqual([]);
  });
});
