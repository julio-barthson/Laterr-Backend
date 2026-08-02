import { describeLead } from './booking-reminders.service';

describe('describeLead', () => {
  it('renders whole days as hours at one day', () => {
    // "in 24 hours" reads better than "in 1 day" in a subject line, and is the
    // phrasing every comparable product uses.
    expect(describeLead(1440)).toBe('in 24 hours');
  });

  it('renders multiple days as days', () => {
    expect(describeLead(2880)).toBe('in 2 days');
  });

  it('renders whole hours as hours', () => {
    expect(describeLead(60)).toBe('in 1 hour');
    expect(describeLead(180)).toBe('in 3 hours');
  });

  it('falls back to minutes for anything else', () => {
    expect(describeLead(30)).toBe('in 30 minutes');
    expect(describeLead(90)).toBe('in 90 minutes');
  });
});
