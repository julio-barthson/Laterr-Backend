import type { RenderedEmail } from '../mail.types';
import {
  button,
  callout,
  escapeHtml,
  fallbackLink,
  layout,
  muted,
  paragraph,
} from './layout';

export interface TemplateContext {
  supportEmail?: string;
}

interface ResetInput extends TemplateContext {
  resetUrl: string;
  expiresInMinutes: number;
}

interface VerifyInput extends TemplateContext {
  verifyUrl: string;
  expiresInMinutes: number;
}

interface PasswordChangedInput extends TemplateContext {
  /** Rendered into the copy so the notice is actionable, not just alarming. */
  changedAt: Date;
  /** Absolute URL of the reset page, for the "this wasn't me" path. */
  resetUrl: string;
}

/** "60 minutes" / "24 hours" — whichever reads more naturally. */
function humanizeMinutes(minutes: number): string {
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return days === 1 ? '24 hours' : `${days} days`;
  }

  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? '1 hour' : `${hours} hours`;
  }

  return `${minutes} minutes`;
}

export function passwordResetEmail({
  resetUrl,
  expiresInMinutes,
  supportEmail,
}: ResetInput): RenderedEmail {
  const window = humanizeMinutes(expiresInMinutes);

  const bodyHtml = [
    paragraph(
      'Someone asked to reset the password on the Laterr account using this email address. Choose a new one here:',
    ),
    button(resetUrl, 'Reset my password'),
    fallbackLink(resetUrl),
    callout({
      eyebrow: 'Good to know',
      title: `The link works once and expires in ${window}.`,
      body: 'If you did not request it, ignore this email — your password stays as it is, and nobody can use the link without access to this inbox.',
    }),
  ].join('\n');

  return {
    subject: 'Reset your Laterr password',
    campaign: 'password-reset',
    html: layout({
      heading: 'Reset your password',
      eyebrow: 'Account security',
      preheader: `Choose a new password. The link expires in ${window}.`,
      bodyHtml,
      supportEmail,
    }),
    text: [
      'Someone asked to reset the password on the Laterr account using this email address.',
      '',
      'Choose a new password here:',
      resetUrl,
      '',
      `This link works once and expires in ${window}.`,
      '',
      'If you did not request it, ignore this email. Your password stays as it is,',
      'and nobody can use the link without access to this inbox.',
    ].join('\n'),
  };
}

export function emailVerificationEmail({
  verifyUrl,
  expiresInMinutes,
  supportEmail,
}: VerifyInput): RenderedEmail {
  const window = humanizeMinutes(expiresInMinutes);

  const bodyHtml = [
    paragraph(
      'Confirm this address so Laterr can reach you about bookings — and so you can recover the account if you ever lose the password.',
    ),
    button(verifyUrl, 'Confirm my email'),
    fallbackLink(verifyUrl),
    muted(
      `This link expires in ${escapeHtml(window)}. You can request a new one from your settings at any time.`,
    ),
  ].join('\n');

  return {
    subject: 'Confirm your email address',
    campaign: 'email-verification',
    html: layout({
      heading: 'Confirm your email',
      eyebrow: 'One quick step',
      preheader: 'Confirm this address so Laterr can reach you about bookings.',
      bodyHtml,
      supportEmail,
    }),
    text: [
      'Confirm this address so Laterr can reach you about bookings — and so you',
      'can recover the account if you ever lose the password.',
      '',
      'Confirm here:',
      verifyUrl,
      '',
      `This link expires in ${window}. You can request a new one from your settings at any time.`,
    ].join('\n'),
  };
}

/**
 * Sent after any successful password change, reset or otherwise.
 *
 * This is the one email in the set the recipient did not ask for, and that is
 * the point: it is the signal that surfaces an account takeover to the real
 * owner while they can still act on it.
 */
export function passwordChangedEmail({
  changedAt,
  resetUrl,
  supportEmail,
}: PasswordChangedInput): RenderedEmail {
  const when = changedAt.toUTCString();

  const bodyHtml = [
    paragraph(
      `The password on your Laterr account was changed on ${escapeHtml(when)}.`,
    ),
    // Literally true, and only because of `sessionsValidFrom`: refresh tokens
    // are revoked *and* every access token minted before the change is rejected
    // on its next request. Without that column this claim would be false for up
    // to JWT_ACCESS_TTL, which is the wrong thing to be loose about in a
    // security notice.
    paragraph(
      'Every other device has been signed out, so you may need to sign in again elsewhere.',
    ),
    callout({
      eyebrow: 'If this was not you',
      title: 'Reset your password immediately.',
      body: 'Whoever made the change is signed in right now.',
      tone: 'critical',
    }),
    button(resetUrl, 'Reset my password'),
    fallbackLink(resetUrl),
  ].join('\n');

  return {
    subject: 'Your Laterr password was changed',
    campaign: 'password-changed',
    html: layout({
      heading: 'Your password was changed',
      eyebrow: 'Account security',
      preheader: `Changed on ${when}. If that was not you, act now.`,
      tone: 'critical',
      bodyHtml,
      supportEmail,
    }),
    text: [
      `The password on your Laterr account was changed on ${when}.`,
      '',
      'Every other device has been signed out, so you may need to sign in again',
      'elsewhere.',
      '',
      'If this was NOT you, reset your password immediately — whoever made the',
      'change is signed in right now:',
      resetUrl,
    ].join('\n'),
  };
}
