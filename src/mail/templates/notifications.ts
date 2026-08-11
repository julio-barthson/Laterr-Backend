import type { RenderedEmail } from '../mail.types';
import {
  button,
  callout,
  codeBlock,
  details,
  escapeHtml,
  fallbackLink,
  layout,
  muted,
  paragraph,
} from './layout';

interface Base {
  supportEmail?: string;
}

// --- Workspace invites -------------------------------------------------------

export interface WorkspaceInviteInput extends Base {
  workspaceName: string;
  inviterName: string;
  role: string;
  code: string;
  /** Where the invite is redeemed. */
  acceptUrl: string;
  expiresAt: Date;
}

/**
 * Delivers a workspace invite.
 *
 * The code is shown as text as well as embedded in the link. Redemption is by
 * code, and the recipient may already be signed in as a different account or
 * open the link on another device — so the code has to survive being read off
 * the screen and typed in by hand.
 */
export function workspaceInviteEmail({
  workspaceName,
  inviterName,
  role,
  code,
  acceptUrl,
  expiresAt,
  supportEmail,
}: WorkspaceInviteInput): RenderedEmail {
  const expires = expiresAt.toUTCString();

  const bodyHtml = [
    paragraph(
      `${escapeHtml(inviterName)} invited you to join <strong>${escapeHtml(workspaceName)}</strong> on Laterr as ${escapeHtml(role)}.`,
    ),
    button(acceptUrl, 'Accept the invite'),
    muted('Or enter this code from your workspaces page:'),
    codeBlock(code),
    fallbackLink(acceptUrl),
    muted(`This invite expires on ${escapeHtml(expires)}.`),
  ].join('\n');

  return {
    subject: `${inviterName} invited you to ${workspaceName} on Laterr`,
    campaign: 'workspace-invite',
    html: layout({
      heading: `Join ${workspaceName}`,
      eyebrow: 'Invitation',
      preheader: `${inviterName} invited you as ${role}.`,
      bodyHtml,
      supportEmail,
    }),
    text: [
      `${inviterName} invited you to join ${workspaceName} on Laterr as ${role}.`,
      '',
      'Accept here:',
      acceptUrl,
      '',
      `Or enter this code on your workspaces page: ${code}`,
      '',
      `This invite expires on ${expires}.`,
    ].join('\n'),
  };
}

// --- Booking requests --------------------------------------------------------

export interface BookingRequestReceivedInput extends Base {
  hostName: string;
  guestName: string;
  guestEmail: string;
  /** Already formatted in the host's timezone by the caller. */
  preferredAt: string;
  message?: string;
  requestsUrl: string;
}

export function bookingRequestReceivedEmail({
  hostName,
  guestName,
  guestEmail,
  preferredAt,
  message,
  requestsUrl,
  supportEmail,
}: BookingRequestReceivedInput): RenderedEmail {
  const bodyHtml = [
    paragraph(
      `${escapeHtml(guestName)} asked to meet you. Nothing is on your calendar yet — it is added when you accept.`,
    ),
    details([
      ['Preferred', preferredAt],
      ['From', `${guestName} (${guestEmail})`],
    ]),
    message ? callout({ eyebrow: 'Their message', title: message }) : '',
    button(requestsUrl, 'Accept or decline'),
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject: `${guestName} asked to meet you`,
    campaign: 'booking-request-received',
    html: layout({
      heading: 'New meeting request',
      eyebrow: 'Needs your decision',
      preheader: `${guestName} — ${preferredAt}. Nothing is on your calendar yet.`,
      bodyHtml,
      supportEmail,
    }),
    text: [
      `Hi ${hostName},`,
      '',
      `${guestName} asked to meet you. Nothing is on your calendar yet — it is`,
      'added when you accept.',
      '',
      `Preferred time: ${preferredAt}`,
      `From:           ${guestName} (${guestEmail})`,
      ...(message ? ['', `Their message: ${message}`] : []),
      '',
      'Accept or decline:',
      requestsUrl,
    ].join('\n'),
  };
}

export interface BookingRequestDecidedInput extends Base {
  hostName: string;
  guestName: string;
  /** Already formatted in the guest's timezone by the caller. */
  preferredAt: string;
  accepted: boolean;
  /** Where the guest can pick another time, if the host declined. */
  bookingUrl?: string;
}

export function bookingRequestDecidedEmail({
  hostName,
  guestName,
  preferredAt,
  accepted,
  bookingUrl,
  supportEmail,
}: BookingRequestDecidedInput): RenderedEmail {
  const heading = accepted
    ? 'Your request was accepted'
    : 'Your request was declined';

  const bodyHtml = [
    paragraph(
      accepted
        ? `${escapeHtml(hostName)} accepted your request to meet on ${escapeHtml(preferredAt)}. They will be in touch with the details.`
        : `${escapeHtml(hostName)} could not make ${escapeHtml(preferredAt)}.`,
    ),
    !accepted && bookingUrl
      ? button(bookingUrl, 'See their available times')
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject: accepted
      ? `${hostName} accepted your meeting request`
      : `${hostName} declined your meeting request`,
    campaign: `booking-request-${accepted ? 'accepted' : 'declined'}`,
    html: layout({
      heading,
      eyebrow: 'Meeting request',
      preheader: accepted
        ? `${hostName} accepted ${preferredAt}.`
        : `${hostName} could not make ${preferredAt}.`,
      tone: accepted ? 'positive' : 'attention',
      bodyHtml,
      supportEmail,
    }),
    text: [
      `Hi ${guestName},`,
      '',
      accepted
        ? `${hostName} accepted your request to meet on ${preferredAt}. They will be in touch with the details.`
        : `${hostName} could not make ${preferredAt}.`,
      ...(!accepted && bookingUrl
        ? ['', 'See their available times:', bookingUrl]
        : []),
    ].join('\n'),
  };
}

// --- Role requests -----------------------------------------------------------

export interface RoleRequestSubmittedInput extends Base {
  requesterEmail: string;
  requestedRole: string;
  reason?: string;
  reviewUrl: string;
}

export function roleRequestSubmittedEmail({
  requesterEmail,
  requestedRole,
  reason,
  reviewUrl,
  supportEmail,
}: RoleRequestSubmittedInput): RenderedEmail {
  const bodyHtml = [
    paragraph(
      `<strong>${escapeHtml(requesterEmail)}</strong> requested the <strong>${escapeHtml(requestedRole)}</strong> role.`,
    ),
    reason ? callout({ eyebrow: 'Their reason', title: reason }) : '',
    button(reviewUrl, 'Review the request'),
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject: `Role request: ${requestedRole} for ${requesterEmail}`,
    campaign: 'role-request-submitted',
    html: layout({
      heading: 'New role request',
      eyebrow: 'Needs review',
      preheader: `${requesterEmail} requested the ${requestedRole} role.`,
      bodyHtml,
      supportEmail,
    }),
    text: [
      `${requesterEmail} requested the ${requestedRole} role.`,
      ...(reason ? ['', `Their reason: ${reason}`] : []),
      '',
      'Review it here:',
      reviewUrl,
    ].join('\n'),
  };
}

export interface RoleRequestDecidedInput extends Base {
  requestedRole: string;
  approved: boolean;
  note?: string;
  appUrl: string;
}

export function roleRequestDecidedEmail({
  requestedRole,
  approved,
  note,
  appUrl,
  supportEmail,
}: RoleRequestDecidedInput): RenderedEmail {
  const bodyHtml = [
    paragraph(
      approved
        ? `Your request for the <strong>${escapeHtml(requestedRole)}</strong> role was approved. It is active now — you may need to reload Laterr to see the new options.`
        : `Your request for the <strong>${escapeHtml(requestedRole)}</strong> role was not approved.`,
    ),
    note
      ? callout({
          eyebrow: 'Note',
          title: note,
          tone: approved ? 'positive' : 'attention',
        })
      : '',
    approved ? button(appUrl, 'Open Laterr') : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject: approved
      ? `You now have the ${requestedRole} role`
      : `Your ${requestedRole} role request was declined`,
    campaign: `role-request-${approved ? 'approved' : 'declined'}`,
    html: layout({
      heading: approved ? 'Role approved' : 'Role request declined',
      eyebrow: 'Role request',
      preheader: approved
        ? `The ${requestedRole} role is active on your account now.`
        : `Your request for the ${requestedRole} role was not approved.`,
      tone: approved ? 'positive' : 'attention',
      bodyHtml,
      supportEmail,
    }),
    text: [
      approved
        ? `Your request for the ${requestedRole} role was approved. It is active now — you may need to reload Laterr to see the new options.`
        : `Your request for the ${requestedRole} role was not approved.`,
      ...(note ? ['', `Note: ${note}`] : []),
    ].join('\n'),
  };
}
