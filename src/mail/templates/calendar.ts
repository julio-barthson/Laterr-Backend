import type { RenderedEmail } from '../mail.types';
import {
  button,
  callout,
  escapeHtml,
  layout,
  muted,
  paragraph,
  secondaryButton,
} from './layout';

export interface CalendarDisconnectedInput {
  /** The external account that stopped working, so the host knows which one. */
  accountEmail: string;
  provider: string;
  settingsUrl: string;
  supportEmail?: string;
}

/**
 * Sent when a host's calendar connection stops working.
 *
 * This is the most consequential operational email Laterr sends. Free/busy
 * lookups fail open by design — a Google outage must not blank out a public
 * booking page — which means a revoked token does not break anything visibly.
 * It just quietly stops Laterr from seeing the host's real commitments, and the
 * booking page starts offering times they are not actually free.
 *
 * So the copy leads with the consequence rather than the cause. "Your calendar
 * connection failed" invites a shrug; "people can now book over your existing
 * meetings" is the thing that gets it fixed today.
 */
export function calendarDisconnectedEmail({
  accountEmail,
  provider,
  settingsUrl,
  supportEmail,
}: CalendarDisconnectedInput): RenderedEmail {
  const bodyHtml = [
    paragraph(
      `Laterr can no longer read your ${escapeHtml(provider)} calendar (<strong>${escapeHtml(accountEmail)}</strong>).`,
    ),
    callout({
      eyebrow: 'What this means right now',
      title: 'Your booking page can offer times you are already busy.',
      body: 'Laterr has no way to see those commitments, so it assumes you are free.',
      tone: 'critical',
    }),
    button(settingsUrl, 'Reconnect my calendar'),
    muted(
      'This usually happens when access is revoked in your Google account, or a password change invalidates it. Reconnecting takes a few seconds and nothing else changes.',
    ),
  ].join('\n');

  return {
    subject: 'Action needed: Laterr cannot see your calendar',
    campaign: 'calendar-disconnected',
    html: layout({
      heading: 'Your calendar is disconnected',
      eyebrow: 'Action needed',
      preheader:
        'People can book over meetings you already have until you reconnect.',
      tone: 'critical',
      bodyHtml,
      supportEmail,
    }),
    text: [
      `Laterr can no longer read your ${provider} calendar (${accountEmail}).`,
      '',
      'Until you reconnect it, your booking page can offer times you are already',
      'busy — Laterr has no way to see those commitments, so it assumes you are free.',
      '',
      'Reconnect here:',
      settingsUrl,
      '',
      'This usually happens when access is revoked in your Google account, or a',
      'password change invalidates it. Reconnecting takes a few seconds.',
    ].join('\n'),
  };
}

export interface MeetingLinkInput {
  eventName: string;
  hostName: string;
  /** Already rendered in the invitee's own timezone. */
  when: string;
  meetingUrl: string;
  manageUrl: string;
  /** Distinguishes a first link from a replacement. */
  changed: boolean;
  supportEmail?: string;
}

/**
 * Sent when a host adds or replaces the join link after the booking was made.
 *
 * The confirmation often goes out before the link exists, so without this the
 * invitee holds a meeting they have no way to join.
 */
export function meetingLinkEmail({
  eventName,
  hostName,
  when,
  meetingUrl,
  manageUrl,
  changed,
  supportEmail,
}: MeetingLinkInput): RenderedEmail {
  const heading = changed
    ? 'The joining link has changed'
    : 'Your joining link';

  const bodyHtml = [
    paragraph(
      changed
        ? `${escapeHtml(hostName)} has changed the joining link for your ${escapeHtml(eventName)} on ${escapeHtml(when)}. The previous link will not work.`
        : `${escapeHtml(hostName)} has added a joining link for your ${escapeHtml(eventName)} on ${escapeHtml(when)}.`,
    ),
    button(meetingUrl, 'Join the meeting'),
    muted(
      `Or paste this in: <a href="${escapeHtml(meetingUrl)}" style="color:#008FDB;word-break:break-all;">${escapeHtml(meetingUrl)}</a>`,
    ),
    secondaryButton(manageUrl, 'Cancel or reschedule'),
  ].join('\n');

  return {
    subject: changed
      ? `Updated joining link: ${eventName}`
      : `Joining link for ${eventName}`,
    campaign: changed ? 'meeting-link-changed' : 'meeting-link-added',
    html: layout({
      heading,
      eyebrow: changed ? 'Link updated' : 'How to join',
      preheader: changed
        ? `${eventName} on ${when} — the old link will not work.`
        : `${eventName} on ${when}.`,
      tone: changed ? 'attention' : 'brand',
      bodyHtml,
      supportEmail,
    }),
    text: [
      changed
        ? `${hostName} has changed the joining link for your ${eventName} on ${when}. The previous link will not work.`
        : `${hostName} has added a joining link for your ${eventName} on ${when}.`,
      '',
      'Join here:',
      meetingUrl,
      '',
      'Cancel or reschedule:',
      manageUrl,
    ].join('\n'),
  };
}
