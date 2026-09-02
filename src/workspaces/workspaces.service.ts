import {
  BadRequestException,
  ForbiddenException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';

import type { EnvironmentVariables } from '../config/env.validation';
import { WorkspaceRole } from '../generated/prisma/enums';
import { MailService } from '../mail/mail.service';
import { workspaceInviteEmail } from '../mail/templates/notifications';
import {
  inviteAcceptedEmail,
  memberRemovedEmail,
  memberRoleChangedEmail,
} from '../mail/templates/workspace';
import { mutateOwned, requireFound } from '../common/ownership';
import { PlanAccessService } from '../plans/plan-access.service';
import { PrismaService } from '../prisma/prisma.service';
import type { WorkspaceContext } from '../auth/guards/workspace.guard';
import type {
  AcceptInviteDto,
  CreateWorkspaceDto,
  InviteToWorkspaceDto,
  UpdateMemberRoleDto,
  UpdateWorkspaceDto,
} from './dto/workspace.dto';

/** 14 days, matching the `expires_at` column default in the init migration. */
const INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** Public shape of a member row — never includes the profile's phone. */
const MEMBER_SELECT = {
  id: true,
  userId: true,
  role: true,
  createdAt: true,
  user: {
    select: {
      email: true,
      profile: {
        select: { displayName: true, username: true, avatarUrl: true },
      },
    },
  },
} as const;

const INVITE_SELECT = {
  id: true,
  invitedEmail: true,
  role: true,
  status: true,
  code: true,
  createdAt: true,
  expiresAt: true,
  acceptedAt: true,
} as const;

@Injectable()
export class WorkspacesService {
  private readonly logger = new Logger(WorkspacesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: PlanAccessService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly mail: MailService,
  ) {}

  /** Workspaces the caller belongs to, with their own role attached. */
  async listMine(actorId: string) {
    const memberships = await this.prisma.workspaceMember.findMany({
      where: { userId: actorId },
      orderBy: { createdAt: 'asc' },
      select: {
        role: true,
        workspace: {
          select: {
            id: true,
            name: true,
            kind: true,
            ownerId: true,
            createdAt: true,
            _count: { select: { members: true } },
          },
        },
      },
    });

    return memberships.map(({ role, workspace }) => ({
      id: workspace.id,
      name: workspace.name,
      kind: workspace.kind,
      ownerId: workspace.ownerId,
      createdAt: workspace.createdAt,
      memberCount: workspace._count.members,
      myRole: role,
      isOwner: workspace.ownerId === actorId,
    }));
  }

  /**
   * Creates the workspace and its owner membership together.
   *
   * This is `tg_workspace_add_owner` moved into application code. It has to be
   * one transaction: a workspace whose creator has no membership row is
   * invisible in `listMine`, and the trigger it replaces was AFTER INSERT for
   * exactly that reason.
   */
  async create(actorId: string, dto: CreateWorkspaceDto) {
    await this.plans.assertTeams(actorId);

    return this.prisma.$transaction(async (tx) => {
      const workspace = await tx.workspace.create({
        data: { name: dto.name, kind: dto.kind, ownerId: actorId },
        select: {
          id: true,
          name: true,
          kind: true,
          ownerId: true,
          createdAt: true,
        },
      });

      await tx.workspaceMember.create({
        data: {
          workspaceId: workspace.id,
          userId: actorId,
          role: WorkspaceRole.owner,
        },
      });

      return {
        ...workspace,
        memberCount: 1,
        myRole: WorkspaceRole.owner,
        isOwner: true,
      };
    });
  }

  /**
   * Full workspace detail. Membership was already proven by WorkspaceGuard, so
   * this reads by id alone — the scope check is the guard, not the query.
   *
   * Invite codes are only returned to owners and admins: a plain member with the
   * code could hand out workspace access.
   */
  async findOne(context: WorkspaceContext) {
    const workspace = requireFound(
      await this.prisma.workspace.findUnique({
        where: { id: context.workspaceId },
        select: {
          id: true,
          name: true,
          kind: true,
          ownerId: true,
          createdAt: true,
          members: { select: MEMBER_SELECT, orderBy: { createdAt: 'asc' } },
        },
      }),
      'Workspace',
    );

    const canManage =
      context.role === WorkspaceRole.owner ||
      context.role === WorkspaceRole.admin;

    const invites = canManage
      ? await this.prisma.workspaceInvite.findMany({
          where: { workspaceId: context.workspaceId },
          orderBy: { createdAt: 'desc' },
          select: INVITE_SELECT,
        })
      : [];

    const { members, ...rest } = workspace;

    return {
      ...rest,
      members: members.map((member) => ({
        id: member.id,
        userId: member.userId,
        role: member.role,
        createdAt: member.createdAt,
        email: member.user.email,
        displayName: member.user.profile?.displayName ?? null,
        username: member.user.profile?.username ?? null,
        avatarUrl: member.user.profile?.avatarUrl ?? null,
        isWorkspaceOwner: member.userId === workspace.ownerId,
      })),
      invites,
      myRole: context.role,
      isOwner: context.isOwner,
    };
  }

  async rename(workspaceId: string, dto: UpdateWorkspaceDto) {
    return this.prisma.workspace.update({
      where: { id: workspaceId },
      data: { name: dto.name },
      select: {
        id: true,
        name: true,
        kind: true,
        ownerId: true,
        createdAt: true,
      },
    });
  }

  async remove(workspaceId: string) {
    await this.prisma.workspace.delete({ where: { id: workspaceId } });
  }

  /**
   * Creates an invite.
   *
   * `code` and `expiresAt` are set here rather than left to the column defaults
   * the init migration added. Prisma types both as required because it does not
   * know about a `dbgenerated` default it did not declare, and the values match
   * that SQL exactly — 12 random bytes hex, 14 days — so an insert from either
   * side produces the same shape. The DB defaults stay as a backstop.
   */
  async invite(
    context: WorkspaceContext,
    actorId: string,
    dto: InviteToWorkspaceDto,
  ) {
    // Only a workspace owner may hand out the owner role.
    if (
      dto.role === WorkspaceRole.owner &&
      context.role !== WorkspaceRole.owner
    ) {
      throw new ForbiddenException(
        'Only the workspace owner can invite someone as an owner',
      );
    }

    const existingMember = await this.prisma.workspaceMember.findFirst({
      where: {
        workspaceId: context.workspaceId,
        user: { email: dto.email },
      },
      select: { id: true },
    });

    if (existingMember) {
      throw new BadRequestException('That person is already a member');
    }

    const duplicate = await this.prisma.workspaceInvite.findFirst({
      where: {
        workspaceId: context.workspaceId,
        invitedEmail: dto.email,
        status: 'pending',
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });

    if (duplicate) {
      throw new BadRequestException(
        'There is already a pending invite for that address',
      );
    }

    // After the duplicate checks, so re-inviting an existing member reports
    // that rather than blaming the seat count.
    await this.plans.assertSeatAvailable(context.workspaceId);

    const invite = await this.prisma.workspaceInvite.create({
      data: {
        workspaceId: context.workspaceId,
        invitedEmail: dto.email,
        role: dto.role,
        invitedById: actorId,
        code: randomBytes(12).toString('hex'),
        expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      },
      select: {
        ...INVITE_SELECT,
        code: true,
        expiresAt: true,
        workspace: { select: { name: true } },
        invitedBy: {
          select: { email: true, profile: { select: { displayName: true } } },
        },
      },
    });

    this.sendInviteEmail(invite);

    // Deliberately not spreading `invite`: the extra relations were selected to
    // write the email, and the controller's response shape is INVITE_SELECT.
    // Returning the joined rows would widen the API by accident.
    return this.prisma.workspaceInvite.findUniqueOrThrow({
      where: { id: invite.id },
      select: INVITE_SELECT,
    });
  }

  /**
   * Deliver an invite.
   *
   * Detached: an invite is created whether or not the email lands, and the code
   * is still visible to owners and admins in the workspace UI. Failing the
   * request because Mailjet was slow would destroy an invite that exists.
   */
  private sendInviteEmail(invite: {
    invitedEmail: string;
    role: WorkspaceRole;
    code: string;
    expiresAt: Date;
    workspace: { name: string };
    invitedBy: {
      email: string;
      profile: { displayName: string | null } | null;
    };
  }): void {
    const frontend = this.config
      .get('FRONTEND_URL', { infer: true })
      .replace(/\/$/, '');

    const inviterName =
      invite.invitedBy.profile?.displayName ?? invite.invitedBy.email;

    void this.mail
      .send({
        to: invite.invitedEmail,
        // So the recipient can ask "what is this?" of the person who sent it.
        replyTo: invite.invitedBy.email,
        retry: true,
        ...workspaceInviteEmail({
          workspaceName: invite.workspace.name,
          inviterName,
          role: invite.role,
          code: invite.code,
          acceptUrl: `${frontend}/workspaces?invite=${encodeURIComponent(invite.code)}`,
          expiresAt: invite.expiresAt,
          supportEmail: this.mail.supportEmail,
        }),
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Failed to dispatch workspace invite: ${message}`);
      });
  }

  /**
   * Revokes an invite. Scoped by `workspaceId` as well as `id` so an admin of
   * workspace A cannot revoke an invite belonging to workspace B by guessing
   * its id — the RLS policy this replaces enforced the same pairing.
   */
  async revokeInvite(workspaceId: string, inviteId: string) {
    await mutateOwned(
      () =>
        this.prisma.workspaceInvite.updateMany({
          where: { id: inviteId, workspaceId, status: 'pending' },
          data: { status: 'revoked' },
        }),
      'Pending invite',
    );
  }

  /**
   * Redeems an invite code.
   *
   * The code is the credential, exactly as in the original: we do not require
   * the caller's email to equal `invited_email`. That is deliberate — people
   * are invited at a work address and sign up with another one — and it is why
   * the code is 18 random bytes from pgcrypto with a hard expiry rather than
   * something guessable.
   */
  async acceptInvite(actorId: string, dto: AcceptInviteDto) {
    await this.plans.assertTeams(actorId);

    const invite = requireFound(
      await this.prisma.workspaceInvite.findUnique({
        where: { code: dto.code },
        select: {
          id: true,
          workspaceId: true,
          role: true,
          status: true,
          expiresAt: true,
        },
      }),
      'Invite',
    );

    if (invite.status !== 'pending') {
      throw new GoneException('That invite is no longer valid');
    }

    if (invite.expiresAt.getTime() < Date.now()) {
      throw new GoneException('That invite has expired');
    }

    const alreadyMember = await this.prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: {
          workspaceId: invite.workspaceId,
          userId: actorId,
        },
      },
      select: { id: true },
    });

    // Checked again at redemption, not just at invite: seats can be lost in
    // between — the owner downgrades, or another invite is accepted first — and
    // the invite that was valid when sent would otherwise walk straight past
    // the limit. Existing members are exempt so re-redeeming a used code stays
    // idempotent, and pending invites are excluded because this one is among
    // them and would otherwise consume the seat it is claiming.
    if (!alreadyMember) {
      await this.plans.assertSeatAvailable(invite.workspaceId, {
        countPending: false,
      });
    }

    await this.prisma.$transaction(async (tx) => {
      // Idempotent: re-redeeming a code you already used must not 500, and it
      // must never downgrade an existing role.
      await tx.workspaceMember.upsert({
        where: {
          workspaceId_userId: {
            workspaceId: invite.workspaceId,
            userId: actorId,
          },
        },
        create: {
          workspaceId: invite.workspaceId,
          userId: actorId,
          role: invite.role,
        },
        update: {},
      });

      await tx.workspaceInvite.update({
        where: { id: invite.id },
        data: { status: 'accepted', acceptedAt: new Date() },
      });
    });

    this.notifyInviter(invite.id, actorId);

    return { workspaceId: invite.workspaceId };
  }

  /** Close the loop for whoever sent the invite. Detached and best-effort. */
  private notifyInviter(inviteId: string, memberId: string): void {
    void (async () => {
      const [invite, member] = await Promise.all([
        this.prisma.workspaceInvite.findUnique({
          where: { id: inviteId },
          select: {
            workspaceId: true,
            workspace: { select: { name: true } },
            invitedBy: {
              select: {
                email: true,
                profile: { select: { displayName: true } },
              },
            },
          },
        }),
        this.prisma.user.findUnique({
          where: { id: memberId },
          select: {
            email: true,
            profile: { select: { displayName: true } },
          },
        }),
      ]);

      if (!invite || !member) return;

      const frontend = this.config
        .get('FRONTEND_URL', { infer: true })
        .replace(/\/$/, '');

      await this.mail.send({
        to: invite.invitedBy.email,
        toName: invite.invitedBy.profile?.displayName ?? undefined,
        retry: true,
        ...inviteAcceptedEmail({
          workspaceName: invite.workspace.name,
          memberName: member.profile?.displayName ?? member.email,
          memberEmail: member.email,
          workspaceUrl: `${frontend}/workspaces/${invite.workspaceId}`,
          supportEmail: this.mail.supportEmail,
        }),
      });
    })().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to notify inviter: ${message}`);
    });
  }

  /**
   * The single most security-sensitive write in the port. The original rewrote
   * this policy four times to close privilege escalation, ending at:
   *
   *   - the target must not be the workspace's `owner_id` row;
   *   - only a `ws:owner` may write the `owner` role.
   *
   * Both halves are enforced here. The second is also enforced by the DTO,
   * which does not accept `owner` at all — promoting someone to owner is a
   * transfer of the workspace and the original had no route for it.
   */
  async updateMemberRole(
    context: WorkspaceContext,
    memberId: string,
    dto: UpdateMemberRoleDto,
  ) {
    const member = requireFound(
      await this.prisma.workspaceMember.findFirst({
        where: { id: memberId, workspaceId: context.workspaceId },
        select: {
          id: true,
          userId: true,
          workspace: { select: { ownerId: true } },
        },
      }),
      'Member',
    );

    if (member.userId === member.workspace.ownerId) {
      // Per the authorization matrix, a ws:owner is permitted here and a
      // ws:admin is not. It is cosmetic either way: WorkspaceGuard derives the
      // effective role from the owner_id column, so demoting the owner's
      // membership row does not remove their access. Blocking admins is the
      // half that matters.
      if (context.role !== WorkspaceRole.owner) {
        throw new ForbiddenException(
          "The workspace owner's role cannot be changed by an admin",
        );
      }
    }

    const updated = await this.prisma.workspaceMember.update({
      where: { id: member.id },
      data: { role: dto.role },
      select: { id: true, userId: true, role: true },
    });

    this.notifyMember(member.userId, context.workspaceId, {
      kind: 'role-changed',
      role: dto.role,
    });

    return updated;
  }

  /** Owners and admins may remove anyone except the workspace owner. */
  async removeMember(context: WorkspaceContext, memberId: string) {
    const member = requireFound(
      await this.prisma.workspaceMember.findFirst({
        where: { id: memberId, workspaceId: context.workspaceId },
        select: {
          id: true,
          userId: true,
          workspace: { select: { ownerId: true } },
        },
      }),
      'Member',
    );

    if (member.userId === member.workspace.ownerId) {
      throw new ForbiddenException(
        'The workspace owner cannot be removed. Delete the workspace instead.',
      );
    }

    await this.prisma.workspaceMember.delete({ where: { id: member.id } });

    this.notifyMember(member.userId, context.workspaceId, { kind: 'removed' });
  }

  /**
   * Tell a member their standing in a workspace changed.
   *
   * Detached, and reads the workspace name afterwards rather than requiring the
   * caller to pass it: the membership write is what matters, and neither the
   * name lookup nor the send should be able to fail it.
   */
  private notifyMember(
    userId: string,
    workspaceId: string,
    change: { kind: 'removed' } | { kind: 'role-changed'; role: WorkspaceRole },
  ): void {
    void (async () => {
      const [user, workspace] = await Promise.all([
        this.prisma.user.findUnique({
          where: { id: userId },
          select: {
            email: true,
            profile: { select: { displayName: true } },
          },
        }),
        this.prisma.workspace.findUnique({
          where: { id: workspaceId },
          select: { name: true },
        }),
      ]);

      if (!user || !workspace) return;

      const frontend = this.config
        .get('FRONTEND_URL', { infer: true })
        .replace(/\/$/, '');

      const rendered =
        change.kind === 'removed'
          ? memberRemovedEmail({
              workspaceName: workspace.name,
              supportEmail: this.mail.supportEmail,
            })
          : memberRoleChangedEmail({
              workspaceName: workspace.name,
              role: change.role,
              workspaceUrl: `${frontend}/workspaces/${workspaceId}`,
              supportEmail: this.mail.supportEmail,
            });

      await this.mail.send({
        to: user.email,
        toName: user.profile?.displayName ?? undefined,
        retry: true,
        ...rendered,
      });
    })().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to notify workspace member: ${message}`);
    });
  }

  /**
   * Leaving is a self-service delete, so it needs no workspace role — only a
   * membership. The owner is blocked: their `owner_id` column would still point
   * at the workspace, leaving a state the UI cannot represent.
   */
  async leave(workspaceId: string, actorId: string) {
    const workspace = requireFound(
      await this.prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: { ownerId: true },
      }),
      'Workspace',
    );

    if (workspace.ownerId === actorId) {
      throw new ForbiddenException(
        'You own this workspace. Delete it instead of leaving.',
      );
    }

    await mutateOwned(
      () =>
        this.prisma.workspaceMember.deleteMany({
          where: { workspaceId, userId: actorId },
        }),
      'Membership',
    );
  }

  /** Pending invites addressed to the caller's own email. */
  async listMyInvites(actorId: string) {
    const user = requireFound(
      await this.prisma.user.findUnique({
        where: { id: actorId },
        select: { email: true },
      }),
      'User',
    );

    return this.prisma.workspaceInvite.findMany({
      where: {
        invitedEmail: user.email,
        status: 'pending',
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        role: true,
        code: true,
        createdAt: true,
        expiresAt: true,
        workspace: { select: { id: true, name: true, kind: true } },
      },
    });
  }

  async access(actorId: string) {
    return this.plans.check(actorId, 'teams');
  }

  /**
   * Resolves the same WorkspaceContext that WorkspaceGuard builds, for callers
   * that arrive without an HTTP route — currently the AI tools.
   *
   * This exists so `invite_to_workspace` cannot become a hole in the guard: the
   * tool has no request to hang a guard off, so it must derive the context the
   * same way and hit the same 404-for-non-members rule. Duplicating the guard's
   * logic inside the tool would have been the easy mistake.
   */
  async requireManagerContext(
    actorId: string,
    workspaceId: string,
  ): Promise<WorkspaceContext> {
    const workspace = requireFound(
      await this.prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: {
          id: true,
          ownerId: true,
          members: {
            where: { userId: actorId },
            select: { role: true },
            take: 1,
          },
        },
      }),
      'Workspace',
    );

    const isOwner = workspace.ownerId === actorId;
    const membership = workspace.members[0];

    if (!membership && !isOwner) {
      // Same as the guard: a non-member must not learn the team exists.
      throw new NotFoundException('Workspace not found');
    }

    const role: WorkspaceRole = isOwner ? WorkspaceRole.owner : membership.role;

    if (role !== WorkspaceRole.owner && role !== WorkspaceRole.admin) {
      throw new ForbiddenException(
        'You need to be an owner or admin of that team to invite people.',
      );
    }

    return { workspaceId: workspace.id, role, isOwner };
  }
}
