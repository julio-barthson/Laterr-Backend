import type { RenderedEmail } from '../mail.types';
import { button, escapeHtml, layout, muted, paragraph } from './layout';

interface Base {
  workspaceName: string;
  supportEmail?: string;
}

export interface InviteAcceptedInput extends Base {
  memberName: string;
  memberEmail: string;
  workspaceUrl: string;
}

/** Tells whoever sent an invite that it landed. */
export function inviteAcceptedEmail({
  workspaceName,
  memberName,
  memberEmail,
  workspaceUrl,
  supportEmail,
}: InviteAcceptedInput): RenderedEmail {
  const bodyHtml = [
    paragraph(
      `<strong>${escapeHtml(memberName)}</strong> (${escapeHtml(memberEmail)}) accepted your invite and has joined <strong>${escapeHtml(workspaceName)}</strong>.`,
    ),
    button(workspaceUrl, 'Open the workspace'),
  ].join('\n');

  return {
    subject: `${memberName} joined ${workspaceName}`,
    campaign: 'workspace-invite-accepted',
    html: layout({
      heading: 'Invite accepted',
      eyebrow: 'Workspace',
      preheader: `${memberName} has joined ${workspaceName}.`,
      tone: 'positive',
      bodyHtml,
      supportEmail,
    }),
    text: [
      `${memberName} (${memberEmail}) accepted your invite and has joined ${workspaceName}.`,
      '',
      workspaceUrl,
    ].join('\n'),
  };
}

export interface MemberRemovedInput extends Base {
  supportEmail?: string;
}

/**
 * Tells someone they are no longer in a workspace.
 *
 * Without it, shared schedules simply disappear from their account with no
 * explanation, which reads as data loss rather than a deliberate change.
 */
export function memberRemovedEmail({
  workspaceName,
  supportEmail,
}: MemberRemovedInput): RenderedEmail {
  const bodyHtml = [
    paragraph(
      `You have been removed from the <strong>${escapeHtml(workspaceName)}</strong> workspace on Laterr.`,
    ),
    paragraph(
      'Anything shared through that workspace is no longer visible to you. Your own account, schedules and bookings are untouched.',
    ),
    muted('If you think this was a mistake, speak to the workspace owner.'),
  ].join('\n');

  return {
    subject: `You have been removed from ${workspaceName}`,
    campaign: 'workspace-member-removed',
    html: layout({
      heading: 'Removed from a workspace',
      eyebrow: 'Workspace',
      preheader: 'Your own account, schedules and bookings are untouched.',
      tone: 'attention',
      bodyHtml,
      supportEmail,
    }),
    text: [
      `You have been removed from the ${workspaceName} workspace on Laterr.`,
      '',
      'Anything shared through that workspace is no longer visible to you. Your',
      'own account, schedules and bookings are untouched.',
      '',
      'If you think this was a mistake, speak to the workspace owner.',
    ].join('\n'),
  };
}

export interface RoleChangedInput extends Base {
  role: string;
  workspaceUrl: string;
}

export function memberRoleChangedEmail({
  workspaceName,
  role,
  workspaceUrl,
  supportEmail,
}: RoleChangedInput): RenderedEmail {
  const bodyHtml = [
    paragraph(
      `Your role in <strong>${escapeHtml(workspaceName)}</strong> is now <strong>${escapeHtml(role)}</strong>.`,
    ),
    paragraph(
      'You may need to reload Laterr for the change to show up in what you can see and do.',
    ),
    button(workspaceUrl, 'Open the workspace'),
  ].join('\n');

  return {
    subject: `Your role in ${workspaceName} changed`,
    campaign: 'workspace-role-changed',
    html: layout({
      heading: 'Your role changed',
      eyebrow: 'Workspace',
      preheader: `You are now ${role} in ${workspaceName}.`,
      bodyHtml,
      supportEmail,
    }),
    text: [
      `Your role in ${workspaceName} is now ${role}.`,
      '',
      'You may need to reload Laterr for the change to show up.',
      '',
      workspaceUrl,
    ].join('\n'),
  };
}
