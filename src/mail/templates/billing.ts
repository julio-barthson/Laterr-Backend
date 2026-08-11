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
 * Billing email.
 *
 * All of it is transactional: each message is the consequence of a payment the
 * recipient set up, and none of it carries an unsubscribe. Someone whose card
 * has failed needs to hear about it whatever their preferences say.
 */

interface Base {
  planName: string;
  billingUrl: string;
  supportEmail?: string;
}

/** Minor units to a readable amount — 899 becomes "8.99". */
function formatAmount(minor: number, currency: string): string {
  const major = (minor / 100).toFixed(2);

  return `${currency.toUpperCase()} ${major}`;
}

function formatDate(date: Date): string {
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export interface SubscriptionActivatedInput extends Base {
  amountMinor?: number;
  currency?: string;
  renewsAt?: Date;
  seats: number;
}

export function subscriptionActivatedEmail({
  planName,
  amountMinor,
  currency,
  renewsAt,
  seats,
  billingUrl,
  supportEmail,
}: SubscriptionActivatedInput): RenderedEmail {
  const price =
    amountMinor !== undefined && currency
      ? formatAmount(amountMinor, currency)
      : undefined;

  const bodyHtml = [
    paragraph(
      `Your <strong>${escapeHtml(planName)}</strong> plan is active. Thank you.`,
    ),
    details(
      [
        ['Plan', planName],
        ...(price ? [['Charged', price] as [string, string]] : []),
        ...(seats > 1 ? [['Seats', String(seats)] as [string, string]] : []),
        ...(renewsAt
          ? [['Renews', formatDate(renewsAt)] as [string, string]]
          : []),
      ],
      'positive',
    ),
    button(billingUrl, 'Manage your plan'),
    muted(
      'You can cancel at any time from your billing page and keep access until the end of the period you have paid for.',
    ),
  ].join('\n');

  return {
    subject: `Your Laterr ${planName} plan is active`,
    campaign: 'subscription-activated',
    html: layout({
      heading: 'Subscription confirmed',
      eyebrow: 'Billing',
      preheader: `Your ${planName} plan is active${price ? ` — ${price}` : ''}.`,
      tone: 'positive',
      bodyHtml,
      supportEmail,
    }),
    text: [
      `Your ${planName} plan is active. Thank you.`,
      '',
      ...(price ? [`Charged: ${price}`] : []),
      ...(seats > 1 ? [`Seats:   ${seats}`] : []),
      ...(renewsAt ? [`Renews:  ${formatDate(renewsAt)}`] : []),
      '',
      'Manage your plan:',
      billingUrl,
    ].join('\n'),
  };
}

export interface PaymentFailedInput extends Base {
  /** When access actually lapses, if the processor has told us. */
  retryUntil?: Date;
}

/**
 * The dunning email.
 *
 * Sent the moment a charge fails, not when access is pulled. The processor
 * retries for days, so this is the window in which the customer can fix a card
 * and lose nothing — and it is the difference between churn they chose and
 * churn that happened to them.
 */
export function paymentFailedEmail({
  planName,
  retryUntil,
  billingUrl,
  supportEmail,
}: PaymentFailedInput): RenderedEmail {
  const bodyHtml = [
    paragraph(
      `We could not take payment for your <strong>${escapeHtml(planName)}</strong> plan. This is usually an expired card or a bank declining an unfamiliar charge.`,
    ),
    callout({
      eyebrow: 'Your plan is still active',
      title: retryUntil
        ? `We keep retrying until ${formatDate(retryUntil)}.`
        : 'We will keep retrying for a few days.',
      body: 'After that it drops back to the free tier. Nothing is lost if you fix it in time — your plan simply continues.',
      tone: 'critical',
    }),
    button(billingUrl, 'Update your payment details'),
  ].join('\n');

  return {
    subject: `Action needed: payment failed for your Laterr ${planName} plan`,
    campaign: 'payment-failed',
    html: layout({
      heading: 'Payment failed',
      eyebrow: 'Action needed',
      preheader: `We could not take payment for your ${planName} plan.`,
      tone: 'critical',
      bodyHtml,
      supportEmail,
    }),
    text: [
      `We could not take payment for your ${planName} plan. This is usually an`,
      'expired card or a bank declining an unfamiliar charge.',
      '',
      retryUntil
        ? `Your plan is still active. If payment has not gone through by ${formatDate(retryUntil)}, it will drop back to the free tier.`
        : 'Your plan is still active for now. We will keep retrying for a few days.',
      '',
      'Update your payment details:',
      billingUrl,
    ].join('\n'),
  };
}

export interface SubscriptionCancelledInput extends Base {
  /** End of the period already paid for. */
  accessUntil?: Date;
}

export function subscriptionCancelledEmail({
  planName,
  accessUntil,
  billingUrl,
  supportEmail,
}: SubscriptionCancelledInput): RenderedEmail {
  const bodyHtml = [
    paragraph(
      `Your <strong>${escapeHtml(planName)}</strong> plan will not renew.`,
    ),
    paragraph(
      accessUntil
        ? `You keep everything until <strong>${escapeHtml(formatDate(accessUntil))}</strong> — the end of the period you have already paid for. Nothing changes before then.`
        : 'You keep everything until the end of the period you have already paid for.',
    ),
    button(billingUrl, 'Reactivate'),
    muted(
      'Changed your mind? Reactivating before the end date costs nothing extra.',
    ),
  ].join('\n');

  return {
    subject: `Your Laterr ${planName} plan is set to cancel`,
    campaign: 'subscription-cancelled',
    html: layout({
      heading: 'Cancellation confirmed',
      eyebrow: 'Billing',
      preheader: accessUntil
        ? `You keep everything until ${formatDate(accessUntil)}.`
        : 'You keep everything until the end of the period you paid for.',
      tone: 'attention',
      bodyHtml,
      supportEmail,
    }),
    text: [
      `Your ${planName} plan will not renew.`,
      '',
      accessUntil
        ? `You keep everything until ${formatDate(accessUntil)} — the end of the period you have already paid for.`
        : 'You keep everything until the end of the period you have already paid for.',
      '',
      'Reactivate:',
      billingUrl,
    ].join('\n'),
  };
}

/**
 * Sent when the period actually ends and the account drops to the free tier.
 *
 * Names what stopped working. "Your subscription ended" tells someone nothing
 * they can act on; "Teams and Roles are switched off" tells them exactly what
 * they will find missing and why.
 */
export function subscriptionExpiredEmail({
  planName,
  billingUrl,
  supportEmail,
}: Base): RenderedEmail {
  const bodyHtml = [
    paragraph(
      `Your <strong>${escapeHtml(planName)}</strong> plan has ended and your account is now on the free tier.`,
    ),
    callout({
      eyebrow: "What's switched off",
      title:
        'Shared workspaces and role requests, and you can keep one schedule.',
      body: 'Nothing has been deleted — resubscribing turns it all back on exactly as it was.',
      tone: 'attention',
    }),
    button(billingUrl, 'Choose a plan'),
  ].join('\n');

  return {
    subject: `Your Laterr ${planName} plan has ended`,
    campaign: 'subscription-expired',
    html: layout({
      heading: 'Your plan has ended',
      eyebrow: 'Billing',
      preheader: 'Your account is now on the free tier. Nothing was deleted.',
      tone: 'attention',
      bodyHtml,
      supportEmail,
    }),
    text: [
      `Your ${planName} plan has ended and your account is now on the free tier.`,
      '',
      'Shared workspaces and role requests are switched off, and you can keep one',
      'schedule. Nothing has been deleted — resubscribing turns it all back on.',
      '',
      'Choose a plan:',
      billingUrl,
    ].join('\n'),
  };
}

export interface RenewalReminderInput extends Base {
  renewsAt: Date;
  amountMinor?: number;
  currency?: string;
}

/**
 * Advance notice before a renewal charge.
 *
 * Sent for yearly plans in particular, where a silent charge twelve months
 * later is both a support ticket and, in the UK and much of the EU, a
 * requirement to give notice of.
 */
export function renewalReminderEmail({
  planName,
  renewsAt,
  amountMinor,
  currency,
  billingUrl,
  supportEmail,
}: RenewalReminderInput): RenderedEmail {
  const price =
    amountMinor !== undefined && currency
      ? formatAmount(amountMinor, currency)
      : undefined;

  const bodyHtml = [
    paragraph('This is your advance notice — nothing has been charged yet.'),
    details([
      ['Plan', planName],
      ['Renews', formatDate(renewsAt)],
      ...(price ? [['Amount', price] as [string, string]] : []),
    ]),
    paragraph(
      'No action is needed if you want to carry on. If you would rather not, cancelling before that date stops the charge and you keep access until then.',
    ),
    button(billingUrl, 'Manage your plan'),
  ].join('\n');

  return {
    subject: `Your Laterr ${planName} plan renews on ${formatDate(renewsAt)}`,
    campaign: 'renewal-reminder',
    html: layout({
      heading: 'Upcoming renewal',
      eyebrow: 'Advance notice',
      preheader: `${planName} renews on ${formatDate(renewsAt)}${price ? ` for ${price}` : ''}.`,
      bodyHtml,
      supportEmail,
    }),
    text: [
      `Your ${planName} plan renews on ${formatDate(renewsAt)}${price ? ` for ${price}` : ''}.`,
      '',
      'No action is needed if you want to carry on. Cancelling before that date',
      'stops the charge and you keep access until then.',
      '',
      'Manage your plan:',
      billingUrl,
    ].join('\n'),
  };
}
