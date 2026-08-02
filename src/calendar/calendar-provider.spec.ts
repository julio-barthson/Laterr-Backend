import { mergeBusy, type BusyInterval } from './calendar-provider';

const at = (hhmm: string) => new Date(`2026-09-01T${hhmm}:00Z`);
const span = (from: string, to: string): BusyInterval => ({
  start: at(from),
  end: at(to),
});
const show = (intervals: BusyInterval[]) =>
  intervals.map(
    (i) =>
      `${i.start.toISOString().slice(11, 16)}-${i.end.toISOString().slice(11, 16)}`,
  );

describe('mergeBusy', () => {
  it('is empty for no input', () => {
    expect(mergeBusy([])).toEqual([]);
  });

  it('leaves disjoint intervals alone but sorts them', () => {
    expect(
      show(mergeBusy([span('14:00', '15:00'), span('09:00', '10:00')])),
    ).toEqual(['09:00-10:00', '14:00-15:00']);
  });

  it('merges overlapping intervals', () => {
    expect(
      show(mergeBusy([span('09:00', '10:00'), span('09:30', '11:00')])),
    ).toEqual(['09:00-11:00']);
  });

  it('merges touching intervals', () => {
    // Two back-to-back meetings are one continuous block of unavailability.
    expect(
      show(mergeBusy([span('09:00', '10:00'), span('10:00', '11:00')])),
    ).toEqual(['09:00-11:00']);
  });

  it('collapses a duplicate reported by two calendars', () => {
    expect(
      show(mergeBusy([span('09:00', '10:00'), span('09:00', '10:00')])),
    ).toEqual(['09:00-10:00']);
  });

  it('absorbs an interval fully inside another', () => {
    expect(
      show(mergeBusy([span('09:00', '17:00'), span('11:00', '12:00')])),
    ).toEqual(['09:00-17:00']);
  });

  it('does not mutate the caller’s array', () => {
    const input = [span('10:00', '11:00'), span('09:00', '09:30')];
    const before = show(input);

    mergeBusy(input);

    expect(show(input)).toEqual(before);
  });

  it('chains a run of overlaps into one block', () => {
    expect(
      show(
        mergeBusy([
          span('09:00', '10:00'),
          span('09:45', '11:00'),
          span('10:30', '12:00'),
          span('14:00', '15:00'),
        ]),
      ),
    ).toEqual(['09:00-12:00', '14:00-15:00']);
  });
});
