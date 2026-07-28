import { SetMetadata } from '@nestjs/common';

import type { WorkspaceRole } from '../../generated/prisma/enums';

export const WORKSPACE_ROLES_KEY = 'workspaceRoles';

/**
 * Require one of the listed per-workspace roles on the workspace identified by
 * the route's `:workspaceId` (or `:id`) parameter. Replaces
 * `workspace_role_of(workspace_id, auth.uid()) IN (...)`.
 *
 * With no arguments, membership alone is required — the equivalent of
 * `is_workspace_member(workspace_id, auth.uid())`.
 */
export const WorkspaceRoles = (...roles: WorkspaceRole[]) =>
  SetMetadata(WORKSPACE_ROLES_KEY, roles);
