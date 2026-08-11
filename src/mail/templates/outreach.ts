import type { RenderedEmail } from '../mail.types';
import {
  button,
  details,
  escapeHtml,
  layout,
  muted,
  paragraph,
} from './layout';

/**
 * Unprompted outreach: the two emails Laterr sends because it decided to, not
 * because the recipient just did something.
 *
 * Both honour `Profile.outreachOptOut` and both carry a one-click unsubscribe.
 * That separation is the whole point of the category — a booking confirmation
 * must never be silenceable, and these must always be.
 */

interface Base {
  unsubscribeUrl: string;
  supportEmail?: string;
}

export interface CheckInInput extends Base {
  /** What the model wrote. Plain text — escaped, never trusted as HTML. */
  message: string;
  scheduleTitle: string;
  replyUrl: string;
}

/**
 * The post-event check-in, delivered rather than left sitting in the app.
 *
 * The body is model-generated, so it is escaped like any other untrusted input
 * — a prompt that talks the model into emitting markup must not reach a
 * recipient's inbox as live HTML.
 */
export function checkInEmail({
  message,
  scheduleTitle,
  replyUrl,
  unsubscribeUrl,
  supportEmail,
}: CheckInInput): RenderedEmail {
  const bodyHtml = [
    paragraph(escapeHtml(message).replace(/\n/g, '<br />')),
    button(replyUrl, 'Reply in Laterr'),
    muted(
      'You are getting this because Laterr checks in after your schedules.',
    ),
  ].join('\n');

  return {
    subject: `How did ${scheduleTitle} go?`,
    campaign: 'post-event-checkin',
    html: layout({
      heading: 'Checking in',
      eyebrow: 'After your schedule',
      preheader: `A quick word about ${scheduleTitle}.`,
      bodyHtml,
      supportEmail,
      unsubscribeUrl,
    }),
    text: [
      message,
      '',
      'Reply in Laterr:',
      replyUrl,
      '',
      'You are getting this because Laterr checks in after your schedules.',
      `Turn these off: ${unsubscribeUrl}`,
    ].join('\n'),
  };
}

export interface ScheduleReminderInput extends Base {
  title: string;
  /** Already rendered in the owner's own timezone. */
  when: string;
  category: string;
  location?: string;
  meetingUrl?: string;
  notes?: string;
  scheduleUrl: string;
  /** "in 1 hour", "in 24 hours". */
  leadLabel: string;
}

/** A reminder for a personal schedule — rent, a flight, a meeting. */
export function scheduleReminderEmail({
  title,
  when,
  category,
  location,
  meetingUrl,
  notes,
  scheduleUrl,
  leadLabel,
  unsubscribeUrl,
  supportEmail,
}: ScheduleReminderInput): RenderedEmail {
  const bodyHtml = [
    paragraph(
      `<strong>${escapeHtml(title)}</strong> is ${escapeHtml(leadLabel)}.`,
    ),
    details([
      ['When', when],
      ...(location ? [['Where', location] as [string, string]] : []),
      ...(notes ? [['Notes', notes] as [string, string]] : []),
    ]),
    meetingUrl
      ? button(meetingUrl, 'Join')
      : button(scheduleUrl, 'Open in Laterr'),
    muted(`Reminders for your ${escapeHtml(category)} schedules.`),
  ].join('\n');

  return {
    subject: `${title} — ${leadLabel}`,
    campaign: 'schedule-reminder',
    html: layout({
      heading: title,
      eyebrow: `Coming up ${leadLabel}`,
      preheader: `${when}${location ? ` · ${location}` : ''}`,
      bodyHtml,
      supportEmail,
      unsubscribeUrl,
    }),
    text: [
      `${title} is ${leadLabel}.`,
      '',
      `When:  ${when}`,
      ...(location ? [`Where: ${location}`] : []),
      ...(meetingUrl ? [`Link:  ${meetingUrl}`] : []),
      ...(notes ? [`Notes: ${notes}`] : []),
      '',
      scheduleUrl,
      '',
      `Turn these reminders off: ${unsubscribeUrl}`,
    ].join('\n'),
  };
}
