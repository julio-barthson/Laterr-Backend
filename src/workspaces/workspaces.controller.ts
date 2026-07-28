import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CurrentWorkspace } from '../auth/decorators/workspace-context.decorator';
import { WorkspaceRoles } from '../auth/decorators/workspace-roles.decorator';
import { WorkspaceGuard } from '../auth/guards/workspace.guard';
import type { WorkspaceContext } from '../auth/guards/workspace.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { WorkspaceRole } from '../generated/prisma/enums';
import {
  AcceptInviteDto,
  CreateWorkspaceDto,
  InviteToWorkspaceDto,
  UpdateMemberRoleDto,
  UpdateWorkspaceDto,
} from './dto/workspace.dto';
import { WorkspacesService } from './workspaces.service';

/**
 * Every route that names a workspace runs WorkspaceGuard, which is what makes
 * the service methods safe to write without an ownership filter — see the note
 * on `findOne`. Routes without a `:id` parameter are scoped by the caller's own
 * user id instead.
 */
@Controller('workspaces')
@UseGuards(WorkspaceGuard)
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspacesService) {}

  /** Whether the caller's plan unlocks Teams, and why. Drives the upgrade badges. */
  @Get('access')
  access(@CurrentUser() user: AuthenticatedUser) {
    return this.workspaces.access(user.id);
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.workspaces.listMine(user.id);
  }

  /** Invites addressed to the caller, so they can join without a pasted code. */
  @Get('invites')
  myInvites(@CurrentUser() user: AuthenticatedUser) {
    return this.workspaces.listMyInvites(user.id);
  }

  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateWorkspaceDto,
  ) {
    return this.workspaces.create(user.id, dto);
  }

  @Post('invites/accept')
  @HttpCode(200)
  accept(@CurrentUser() user: AuthenticatedUser, @Body() dto: AcceptInviteDto) {
    return this.workspaces.acceptInvite(user.id, dto);
  }

  @Get(':id')
  @WorkspaceRoles()
  findOne(@CurrentWorkspace() context: WorkspaceContext) {
    return this.workspaces.findOne(context);
  }

  @Patch(':id')
  @WorkspaceRoles(WorkspaceRole.owner)
  rename(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateWorkspaceDto,
  ) {
    return this.workspaces.rename(id, dto);
  }

  @Delete(':id')
  @WorkspaceRoles(WorkspaceRole.owner)
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.workspaces.remove(id);
  }

  /** Membership alone — anyone in the workspace may leave it. */
  @Delete(':id/membership')
  @WorkspaceRoles()
  @HttpCode(204)
  async leave(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.workspaces.leave(id, user.id);
  }

  @Post(':id/invites')
  @WorkspaceRoles(WorkspaceRole.owner, WorkspaceRole.admin)
  invite(
    @CurrentWorkspace() context: WorkspaceContext,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: InviteToWorkspaceDto,
  ) {
    return this.workspaces.invite(context, user.id, dto);
  }

  @Delete(':id/invites/:inviteId')
  @WorkspaceRoles(WorkspaceRole.owner, WorkspaceRole.admin)
  @HttpCode(204)
  async revokeInvite(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('inviteId', ParseUUIDPipe) inviteId: string,
  ) {
    await this.workspaces.revokeInvite(id, inviteId);
  }

  @Patch(':id/members/:memberId')
  @WorkspaceRoles(WorkspaceRole.owner, WorkspaceRole.admin)
  updateMemberRole(
    @CurrentWorkspace() context: WorkspaceContext,
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body() dto: UpdateMemberRoleDto,
  ) {
    return this.workspaces.updateMemberRole(context, memberId, dto);
  }

  @Delete(':id/members/:memberId')
  @WorkspaceRoles(WorkspaceRole.owner, WorkspaceRole.admin)
  @HttpCode(204)
  async removeMember(
    @CurrentWorkspace() context: WorkspaceContext,
    @Param('memberId', ParseUUIDPipe) memberId: string,
  ) {
    await this.workspaces.removeMember(context, memberId);
  }
}
