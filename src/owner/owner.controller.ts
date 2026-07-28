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
  Query,
} from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { AuthenticatedUser } from '../auth/auth.types';
import { AppRole } from '../generated/prisma/enums';
import {
  AuditLogQueryDto,
  CreateAnnouncementDto,
  SetAnnouncementActiveDto,
  UpdatePlatformSettingsDto,
  UpsertFeatureFlagDto,
} from './dto/owner.dto';
import { OwnerService } from './owner.service';

/**
 * Platform owner console — the widest privilege in the app, so it gates on the
 * token *and* re-reads `user_roles` inside every service method.
 *
 * Two routes from the original are deliberately absent:
 *
 *  - `generateImpersonateLink` issued a Supabase magic link. There is no email
 *    delivery in this build (the original had none either — it relied on
 *    Supabase's own transactional mail), and minting a bearer credential for
 *    another user's account with nowhere safe to send it is not something to
 *    reimplement blind. Revisit alongside Mailjet.
 *  - `inviteOwner` emailed a hardcoded address to bootstrap the owner account.
 *    PLATFORM_OWNER_EMAIL now does that at registration, so the route has no
 *    remaining purpose.
 */
@Controller('owner')
@Roles(AppRole.owner)
export class OwnerController {
  constructor(private readonly owner: OwnerService) {}

  @Get('overview')
  overview(@CurrentUser() user: AuthenticatedUser) {
    return this.owner.overview(user.id);
  }

  @Patch('settings')
  updateSettings(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdatePlatformSettingsDto,
  ) {
    return this.owner.updateSettings(user.id, dto);
  }

  @Get('feature-flags')
  flags(@CurrentUser() user: AuthenticatedUser) {
    return this.owner.listFlags(user.id);
  }

  @Post('feature-flags')
  @HttpCode(200)
  upsertFlag(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpsertFeatureFlagDto,
  ) {
    return this.owner.upsertFlag(user.id, dto);
  }

  @Delete('feature-flags/:key')
  @HttpCode(204)
  async deleteFlag(
    @CurrentUser() user: AuthenticatedUser,
    @Param('key') key: string,
  ) {
    await this.owner.deleteFlag(user.id, key);
  }

  @Get('announcements')
  announcements(@CurrentUser() user: AuthenticatedUser) {
    return this.owner.listAnnouncements(user.id);
  }

  @Post('announcements')
  createAnnouncement(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateAnnouncementDto,
  ) {
    return this.owner.createAnnouncement(user.id, dto);
  }

  @Patch('announcements/:id')
  @HttpCode(204)
  async setAnnouncementActive(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetAnnouncementActiveDto,
  ) {
    await this.owner.setAnnouncementActive(user.id, id, dto.active);
  }

  @Get('users')
  users(@CurrentUser() user: AuthenticatedUser, @Query('search') search = '') {
    return this.owner.listUsers(user.id, search);
  }

  @Post('users/:userId/force-signout')
  @HttpCode(200)
  forceSignOut(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.owner.forceSignOut(user.id, userId);
  }

  @Delete('users/:userId')
  @HttpCode(200)
  deleteUser(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.owner.deleteUser(user.id, userId);
  }

  @Get('workspaces')
  workspaces(@CurrentUser() user: AuthenticatedUser) {
    return this.owner.listWorkspaces(user.id);
  }

  @Get('audit-log')
  auditLog(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: AuditLogQueryDto,
  ) {
    return this.owner.auditLog(user.id, query.limit);
  }
}

/** Ungated "am I the owner?" check, for the same reason as /admin-access. */
@Controller('owner-access')
export class OwnerAccessController {
  constructor(private readonly owner: OwnerService) {}

  @Get()
  access(@CurrentUser() user: AuthenticatedUser) {
    return this.owner.access(user.id);
  }
}
