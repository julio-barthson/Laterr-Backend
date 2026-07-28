import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';

import type { WorkspaceRole } from '../../generated/prisma/enums';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth.types';
import { WORKSPACE_ROLES_KEY } from '../decorators/workspace-roles.decorator';

export interface WorkspaceContext {
  workspaceId: string;
  role: WorkspaceRole;
  /** True when the caller is the workspace's owner_id, not merely a member. */
  isOwner: boolean;
}

/**
 * Replaces `is_workspace_member()` and `workspace_role_of()`.
 *
 * Unlike RolesGuard this reads the database on every request: workspace roles
 * change far more often than platform roles, and a stale membership is a
 * cross-tenant leak rather than a mildly over-privileged session.
 *
 * A non-member gets 404, not 403 — 403 would confirm the workspace exists to
 * someone with no business knowing that.
 */
@Injectable()
export class WorkspaceGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<WorkspaceRole[]>(
      WORKSPACE_ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (required === undefined) {
      return true;
    }

    const request = context.switchToHttp().getRequest<
      Request & {
        user?: AuthenticatedUser;
        workspace?: WorkspaceContext;
      }
    >();

    const user = request.user;

    if (!user) {
      throw new ForbiddenException('Authentication required');
    }

    const params = request.params as Record<string, string | undefined>;
    const workspaceId = params.workspaceId ?? params.id;

    if (!workspaceId) {
      throw new NotFoundException('Workspace not found');
    }

    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: {
        id: true,
        ownerId: true,
        members: {
          where: { userId: user.id },
          select: { role: true },
          take: 1,
        },
      },
    });

    if (!workspace) {
      throw new NotFoundException('Workspace not found');
    }

    const isOwner = workspace.ownerId === user.id;
    const membership = workspace.members[0];

    if (!membership && !isOwner) {
      throw new NotFoundException('Workspace not found');
    }

    // The owner column wins over the membership row. tg_workspace_add_owner
    // kept the two in sync; that is now service-layer logic, and a workspace
    // whose owner row went missing must not lock its owner out.
    const role: WorkspaceRole = isOwner ? 'owner' : membership.role;

    if (required.length > 0 && !required.includes(role)) {
      throw new ForbiddenException(
        `Requires workspace role: ${required.join(' or ')}`,
      );
    }

    request.workspace = { workspaceId: workspace.id, role, isOwner };

    return true;
  }
}
