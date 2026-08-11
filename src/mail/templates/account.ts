import type { RenderedEmail } from '../mail.types';
import {
  button,
  callout,
  details,
  escapeHtml,
  layout,
  muted,
  paragraph,
} from './layout';

/**
 * Account and security notices.
 *
 * All transactional, none carrying an unsubscribe: every message here reports
 * something that changed about the recipient's access, which is precisely what
 * they need to hear about whatever their preferences say.
 */

interface Base {
  supportEmail?: string;
}

export interface AccountDeletedInput extends Base {
  /** Named so the recipient knows which account, if they have more than one. */
  email: string;
}

/**
 * Sent to a user whose account a platform owner deleted.
 *
 * Sent *before* the delete, since afterwards there is no address to send to.
 * There is no undo and the email does not pretend otherwise — it says what
 * happened and who to contact, which is the only useful thing left.
 */
export function accountDeletedEmail({
  email,
  supportEmail,
}: AccountDeletedInput): RenderedEmail {
  const bodyHtml = [
    paragraph(
      `The Laterr account for <strong>${escapeHtml(email)}</strong> has been closed by an administrator.`,
    ),
    paragraph(
      'Your schedules, event types and booking history have been removed, and any upcoming bookings have been cancelled. The people who had booked you have been told.',
    ),
    supportEmail
      ? muted(
          `If you think this was a mistake, reply to this email or write to ${escapeHtml(supportEmail)}.`,
        )
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject: 'Your Laterr account has been closed',
    campaign: 'account-deleted',
    html: layout({
      heading: 'Account closed',
      eyebrow: 'Account',
      preheader: `The account for ${email} has been closed by an administrator.`,
      tone: 'critical',
      bodyHtml,
      supportEmail,
    }),
    text: [
      `The Laterr account for ${email} has been closed by an administrator.`,
      '',
      'Your schedules, event types and booking history have been removed, and any',
      'upcoming bookings have been cancelled. The people who had booked you have',
      'been told.',
      ...(supportEmail
        ? ['', `If you think this was a mistake, write to ${supportEmail}.`]
        : []),
    ].join('\n'),
  };
}

export interface SessionsEndedInput extends Base {
  signInUrl: string;
}

export function sessionsEndedEmail({
  signInUrl,
  supportEmail,
}: SessionsEndedInput): RenderedEmail {
  const bodyHtml = [
    paragraph(
      'You have been signed out of Laterr on every device by an administrator.',
    ),
    paragraph(
      'Your account and everything in it are unaffected — you can sign back in with your usual password.',
    ),
    button(signInUrl, 'Sign back in'),
  ].join('\n');

  return {
    subject: 'You have been signed out of Laterr',
    campaign: 'sessions-ended',
    html: layout({
      heading: 'Signed out everywhere',
      eyebrow: 'Account security',
      preheader:
        'Your account and everything in it are unaffected — just sign back in.',
      tone: 'attention',
      bodyHtml,
      supportEmail,
    }),
    text: [
      'You have been signed out of Laterr on every device by an administrator.',
      '',
      'Your account and everything in it are unaffected — you can sign back in',
      'with your usual password.',
      '',
      signInUrl,
    ].join('\n'),
  };
}

export interface NewSignInInput extends Base {
  /** Already humanised — "Chrome on Windows", not a raw UA string. */
  device: string;
  ipAddress?: string;
  at: Date;
  secureAccountUrl: string;
}

/**
 * Notice of a sign-in from a device we have not seen before.
 *
 * Deliberately low-alarm in tone. The overwhelming majority are the owner on a
 * new laptop, and an email that shouts about every one of those trains people
 * to ignore the one that matters.
 */
export function newSignInEmail({
  device,
  ipAddress,
  at,
  secureAccountUrl,
  supportEmail,
}: NewSignInInput): RenderedEmail {
  const when = at.toUTCString();

  const bodyHtml = [
    paragraph('Your Laterr account was signed in to from a new device.'),
    details([
      ['Device', device],
      ...(ipAddress ? [['IP address', ipAddress] as [string, string]] : []),
      ['When', when],
    ]),
    muted(
      'If this was you, there is nothing to do. If it was not, change your password — that signs out every other device immediately.',
    ),
    button(secureAccountUrl, 'Change my password'),
  ].join('\n');

  return {
    subject: 'New sign-in to your Laterr account',
    campaign: 'new-device-signin',
    html: layout({
      heading: 'New sign-in',
      eyebrow: 'Account security',
      preheader: `${device} — if that was you, there is nothing to do.`,
      bodyHtml,
      supportEmail,
    }),
    text: [
      'Your Laterr account was signed in to from a new device.',
      '',
      `Device:     ${device}`,
      ...(ipAddress ? [`IP address: ${ipAddress}`] : []),
      `When:       ${when}`,
      '',
      'If this was you, there is nothing to do. If it was not, change your',
      'password — that signs out every other device immediately:',
      secureAccountUrl,
    ].join('\n'),
  };
}

export interface GoogleLinkedInput extends Base {
  googleEmail: string;
  secureAccountUrl: string;
}

/**
 * Notice that a Google identity was attached to an existing password account.
 *
 * The linking itself is safe — it only happens on a Google-verified address
 * matching the account's own — but it adds a second way to sign in, and that is
 * exactly the kind of change an account owner should hear about unprompted.
 */
export function googleLinkedEmail({
  googleEmail,
  secureAccountUrl,
  supportEmail,
}: GoogleLinkedInput): RenderedEmail {
  const bodyHtml = [
    paragraph(
      `The Google account <strong>${escapeHtml(googleEmail)}</strong> can now be used to sign in to your Laterr account.`,
    ),
    paragraph(
      'Your password still works as before. This was only possible because Google confirmed that address belongs to you.',
    ),
    callout({
      eyebrow: 'If you did not do this',
      title: 'Change your password.',
      body: 'That signs out every other device immediately.',
      tone: 'attention',
    }),
    button(secureAccountUrl, 'Change my password'),
  ].join('\n');

  return {
    subject: 'Google sign-in was added to your Laterr account',
    campaign: 'google-linked',
    html: layout({
      heading: 'Google sign-in added',
      eyebrow: 'Account security',
      preheader: `${googleEmail} can now be used to sign in. Your password still works.`,
      bodyHtml,
      supportEmail,
    }),
    text: [
      `The Google account ${googleEmail} can now be used to sign in to your Laterr account.`,
      '',
      'Your password still works as before. This was only possible because Google',
      'confirmed that address belongs to you.',
      '',
      'If you did not do this, change your password:',
      secureAccountUrl,
    ].join('\n'),
  };
}
