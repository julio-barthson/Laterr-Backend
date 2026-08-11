/**
 * Renders every email template to `tmp/email-preview/` with representative
 * sample data, then writes an index page linking them all.
 *
 *   npm run email:preview
 *
 * Email design cannot be checked by reading the source — the whole point of the
 * table markup is that it renders differently everywhere. This is the loop:
 * change a template, re-run, open `tmp/email-preview/index.html`.
 *
 * No database, no Mailjet, no server. The templates are pure functions of their
 * input, which is exactly what makes this possible.
 */

import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';

import type { RenderedEmail } from '../src/mail/mail.types';
import {
  accountDeletedEmail,
  googleLinkedEmail,
  newSignInEmail,
  sessionsEndedEmail,
} from '../src/mail/templates/account';
import {
  paymentFailedEmail,
  renewalReminderEmail,
  subscriptionActivatedEmail,
  subscriptionCancelledEmail,
  subscriptionExpiredEmail,
} from '../src/mail/templates/billing';
import {
  bookingCancelledEmail,
  bookingConfirmedHostEmail,
  bookingConfirmedInviteeEmail,
  bookingReminderEmail,
  bookingRescheduledEmail,
} from '../src/mail/templates/booking';
import {
  calendarDisconnectedEmail,
  meetingLinkEmail,
} from '../src/mail/templates/calendar';
import {
  emailVerificationEmail,
  passwordChangedEmail,
  passwordResetEmail,
} from '../src/mail/templates';
import {
  bookingRequestDecidedEmail,
  bookingRequestReceivedEmail,
  roleRequestDecidedEmail,
  roleRequestSubmittedEmail,
  workspaceInviteEmail,
} from '../src/mail/templates/notifications';
import {
  checkInEmail,
  scheduleReminderEmail,
} from '../src/mail/templates/outreach';
import {
  inviteAcceptedEmail,
  memberRemovedEmail,
  memberRoleChangedEmail,
} from '../src/mail/templates/workspace';

const OUT_DIR = join(process.cwd(), 'tmp', 'email-preview');

const supportEmail = 'hello@mylaterr.com';

/** Long enough to exercise wrapping, real enough to judge the typography. */
const booking = {
  eventName: 'Discovery call',
  host: { name: 'Tomi Williams', email: 'tomi@mylaterr.com' },
  invitee: { name: "Ada O'Brien", email: 'ada@example.com' },
  startsAt: new Date('2026-09-01T09:00:00Z'),
  endsAt: new Date('2026-09-01T09:30:00Z'),
  timezone: 'Africa/Lagos',
  location: 'Google Meet',
  meetingUrl: 'https://meet.google.com/abc-defg-hij',
  notes: 'Bring the Q3 numbers.',
  manageUrl: 'https://mylaterr.com/b/tok_9f2a4c8e1b7d',
  supportEmail,
};

const billing = {
  planName: 'Individual',
  billingUrl: 'https://mylaterr.com/settings/billing',
  supportEmail,
};

/** Grouped the way the templates are, so a missing one is obvious. */
const groups: Array<[string, Array<[string, RenderedEmail]>]> = [
  [
    'Auth',
    [
      [
        'password-reset',
        passwordResetEmail({
          resetUrl: 'https://mylaterr.com/reset?token=9f2a4c8e1b7d',
          expiresInMinutes: 60,
          supportEmail,
        }),
      ],
      [
        'email-verification',
        emailVerificationEmail({
          verifyUrl: 'https://mylaterr.com/verify?token=9f2a4c8e1b7d',
          expiresInMinutes: 1440,
          supportEmail,
        }),
      ],
      [
        'password-changed',
        passwordChangedEmail({
          changedAt: new Date('2026-08-11T14:32:00Z'),
          resetUrl: 'https://mylaterr.com/forgot',
          supportEmail,
        }),
      ],
    ],
  ],
  [
    'Booking',
    [
      ['booking-confirmed-invitee', bookingConfirmedInviteeEmail(booking)],
      ['booking-confirmed-host', bookingConfirmedHostEmail(booking)],
      [
        'booking-cancelled',
        bookingCancelledEmail(
          {
            ...booking,
            cancelledBy: 'host',
            reason: 'Something urgent came up on my side — sorry.',
            rebookUrl: 'https://mylaterr.com/tomi',
          },
          'invitee',
        ),
      ],
      [
        'booking-rescheduled',
        bookingRescheduledEmail(
          {
            ...booking,
            previousStartsAt: new Date('2026-08-28T14:00:00Z'),
            previousEndsAt: new Date('2026-08-28T14:30:00Z'),
            reason: 'Clash with a flight.',
          },
          'invitee',
        ),
      ],
      [
        'booking-reminder',
        bookingReminderEmail({ ...booking, leadLabel: 'in 1 hour' }, 'invitee'),
      ],
    ],
  ],
  [
    'Billing',
    [
      [
        'subscription-activated',
        subscriptionActivatedEmail({
          ...billing,
          amountMinor: 899,
          currency: 'usd',
          renewsAt: new Date('2027-08-11'),
          seats: 3,
        }),
      ],
      [
        'payment-failed',
        paymentFailedEmail({ ...billing, retryUntil: new Date('2026-08-25') }),
      ],
      [
        'subscription-cancelled',
        subscriptionCancelledEmail({
          ...billing,
          accessUntil: new Date('2026-09-11'),
        }),
      ],
      ['subscription-expired', subscriptionExpiredEmail(billing)],
      [
        'renewal-reminder',
        renewalReminderEmail({
          ...billing,
          renewsAt: new Date('2026-08-18'),
          amountMinor: 8900,
          currency: 'usd',
        }),
      ],
    ],
  ],
  [
    'Account',
    [
      [
        'account-deleted',
        accountDeletedEmail({ email: 'ada@example.com', supportEmail }),
      ],
      [
        'sessions-ended',
        sessionsEndedEmail({
          signInUrl: 'https://mylaterr.com/auth',
          supportEmail,
        }),
      ],
      [
        'new-signin',
        newSignInEmail({
          device: 'Chrome on Windows',
          ipAddress: '102.89.34.12',
          at: new Date('2026-08-11T14:32:00Z'),
          secureAccountUrl: 'https://mylaterr.com/settings',
          supportEmail,
        }),
      ],
      [
        'google-linked',
        googleLinkedEmail({
          googleEmail: 'ada@gmail.com',
          secureAccountUrl: 'https://mylaterr.com/settings',
          supportEmail,
        }),
      ],
    ],
  ],
  [
    'Calendar',
    [
      [
        'calendar-disconnected',
        calendarDisconnectedEmail({
          accountEmail: 'tomi@gmail.com',
          provider: 'Google',
          settingsUrl: 'https://mylaterr.com/settings/calendar',
          supportEmail,
        }),
      ],
      [
        'meeting-link-changed',
        meetingLinkEmail({
          eventName: 'Discovery call',
          hostName: 'Tomi Williams',
          when: 'Monday, 1 September 2026 at 10:00',
          meetingUrl: 'https://meet.google.com/abc-defg-hij',
          manageUrl: 'https://mylaterr.com/b/tok_9f2a4c8e1b7d',
          changed: true,
          supportEmail,
        }),
      ],
    ],
  ],
  [
    'Notifications',
    [
      [
        'workspace-invite',
        workspaceInviteEmail({
          workspaceName: 'Zionstand',
          inviterName: 'Tomi Williams',
          role: 'editor',
          code: 'K4T9-8B2Q',
          acceptUrl: 'https://mylaterr.com/invite/K4T98B2Q',
          expiresAt: new Date('2026-08-18T12:00:00Z'),
          supportEmail,
        }),
      ],
      [
        'booking-request-received',
        bookingRequestReceivedEmail({
          hostName: 'Tomi',
          guestName: "Ada O'Brien",
          guestEmail: 'ada@example.com',
          preferredAt: 'Monday, 1 September at 10:00',
          message: 'Would love 20 minutes to talk through the pilot.',
          requestsUrl: 'https://mylaterr.com/requests',
          supportEmail,
        }),
      ],
      [
        'booking-request-declined',
        bookingRequestDecidedEmail({
          hostName: 'Tomi',
          guestName: 'Ada',
          preferredAt: 'Monday, 1 September at 10:00',
          accepted: false,
          bookingUrl: 'https://mylaterr.com/tomi',
          supportEmail,
        }),
      ],
      [
        'role-request-submitted',
        roleRequestSubmittedEmail({
          requesterEmail: 'ada@example.com',
          requestedRole: 'admin',
          reason: 'I run onboarding for the Lagos team.',
          reviewUrl: 'https://mylaterr.com/admin/roles',
          supportEmail,
        }),
      ],
      [
        'role-request-approved',
        roleRequestDecidedEmail({
          requestedRole: 'admin',
          approved: true,
          note: 'Welcome aboard.',
          appUrl: 'https://mylaterr.com',
          supportEmail,
        }),
      ],
    ],
  ],
  [
    'Workspace',
    [
      [
        'invite-accepted',
        inviteAcceptedEmail({
          workspaceName: 'Zionstand',
          memberName: 'Ada',
          memberEmail: 'ada@example.com',
          workspaceUrl: 'https://mylaterr.com/workspaces/1',
          supportEmail,
        }),
      ],
      [
        'member-removed',
        memberRemovedEmail({ workspaceName: 'Zionstand', supportEmail }),
      ],
      [
        'role-changed',
        memberRoleChangedEmail({
          workspaceName: 'Zionstand',
          role: 'viewer',
          workspaceUrl: 'https://mylaterr.com/workspaces/1',
          supportEmail,
        }),
      ],
    ],
  ],
  [
    'Outreach',
    [
      [
        'post-event-checkin',
        checkInEmail({
          message:
            'How did the discovery call go?\n\nIf it went well, I can help you draft the follow-up while it is still fresh.',
          scheduleTitle: 'Discovery call',
          replyUrl: 'https://mylaterr.com/chat',
          unsubscribeUrl: 'https://mylaterr.com/u/9f2a4c8e',
          supportEmail,
        }),
      ],
      [
        'schedule-reminder',
        scheduleReminderEmail({
          title: 'Flight to Abuja',
          when: 'Tuesday, 12 August at 06:20 (WAT)',
          category: 'travel',
          location: 'Murtala Muhammed Intl, Terminal 2',
          notes: 'Check-in opens 24 hours before.',
          scheduleUrl: 'https://mylaterr.com/schedules/1',
          leadLabel: 'in 1 hour',
          unsubscribeUrl: 'https://mylaterr.com/u/9f2a4c8e',
          supportEmail,
        }),
      ],
    ],
  ],
];

mkdirSync(OUT_DIR, { recursive: true });

let count = 0;
const sections: string[] = [];

for (const [group, entries] of groups) {
  const items = entries.map(([name, email]) => {
    writeFileSync(join(OUT_DIR, `${name}.html`), email.html, 'utf8');
    writeFileSync(join(OUT_DIR, `${name}.txt`), email.text, 'utf8');
    count += 1;

    return `<li><a href="${name}.html">${name}</a><small>${email.subject}</small><a class="txt" href="${name}.txt">text</a></li>`;
  });

  sections.push(`<h2>${group}</h2><ul>${items.join('')}</ul>`);
}

writeFileSync(
  join(OUT_DIR, 'index.html'),
  `<!doctype html><html><head><meta charset="utf-8"><title>Laterr email previews</title>
<style>
  body { margin:0; padding:48px 32px; background:#EEF3F8; color:#101A35;
         font-family:'Segoe UI',system-ui,sans-serif; }
  .wrap { max-width:760px; margin:0 auto; }
  h1 { font-size:28px; letter-spacing:-0.5px; margin:0 0 4px; }
  p.lead { color:#717A8C; margin:0 0 32px; }
  h2 { font-size:12px; letter-spacing:1.2px; text-transform:uppercase;
       color:#008FDB; margin:32px 0 10px; }
  ul { list-style:none; margin:0; padding:0; background:#fff; border:1px solid #E3E9F2;
       border-radius:14px; overflow:hidden; }
  li { display:flex; align-items:center; gap:12px; padding:12px 18px;
       border-bottom:1px solid #EEF3F8; }
  li:last-child { border-bottom:0; }
  li a { color:#101A35; font-weight:600; text-decoration:none; }
  li a:hover { color:#008FDB; }
  small { color:#717A8C; flex:1; }
  .txt { font-size:12px; color:#717A8C !important; font-weight:400 !important; }
</style></head><body><div class="wrap">
<h1>Laterr email previews</h1>
<p class="lead">${count} transactional templates, rendered with sample data.</p>
${sections.join('')}
</div></body></html>`,
  'utf8',
);

console.log(`Rendered ${count} emails to ${OUT_DIR}`);
console.log(`Open ${join(OUT_DIR, 'index.html')}`);
