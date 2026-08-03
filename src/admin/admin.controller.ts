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
import { AdminService } from './admin.service';
import {
  AuditLogQueryDto,
  SetUserRoleDto,
  UpdateSubscriptionDto,
} from './dto/admin.dto';
import { DecideRoleRequestDto } from '../roles/dto/role-request.dto';

/**
 * Admin console. Gated twice: `@Roles` on the class rejects a token without the
 * role, and every service method re-reads `user_roles` so a revocation takes
 * effect immediately rather than at the next token refresh.
 *
 * `/access` is deliberately outside the class gate — the app shell asks "am I an
 * admin?" on every page load and must get `false`, not a 403.
 */
@Controller('admin')
@Roles(AppRole.admin)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('stats')
  stats(@CurrentUser() user: AuthenticatedUser) {
    return this.admin.stats(user.id);
  }

  @Get('users')
  users(@CurrentUser() user: AuthenticatedUser) {
    return this.admin.listUsers(user.id);
  }

  @Post('users/:userId/roles')
  @HttpCode(200)
  setUserRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: SetUserRoleDto,
  ) {
    return this.admin.setUserRole(user.id, userId, dto);
  }

  @Patch('users/:userId/subscription')
  updateSubscription(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdateSubscriptionDto,
  ) {
    return this.admin.updateSubscription(user.id, userId, dto);
  }

  @Get('role-requests')
  roleRequests(@CurrentUser() user: AuthenticatedUser) {
    return this.admin.listRoleRequests(user.id);
  }

  @Post('role-requests/:id/decision')
  @HttpCode(200)
  decide(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DecideRoleRequestDto,
  ) {
    return this.admin.decideRoleRequest(
      user.id,
      id,
      dto.decision,
      dto.note ?? null,
    );
  }

  @Get('schedules')
  schedules(@CurrentUser() user: AuthenticatedUser) {
    return this.admin.listSchedules(user.id);
  }

  @Delete('schedules/:id')
  @HttpCode(204)
  async deleteSchedule(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.admin.deleteSchedule(user.id, id);
  }

  @Get('booking-requests')
  bookingRequests(@CurrentUser() user: AuthenticatedUser) {
    return this.admin.listBookingRequests(user.id);
  }

  /**
   * The audit trail, readable by the admins who fill it.
   *
   * Every privileged action here is recorded, but until now only the owner
   * console could read the table — so an admin could grant roles, delete other
   * people's schedules and change plans with no way to see what they or any
   * other admin had done. An append-only log nobody can read is not
   * accountability.
   */
  @Get('audit-log')
  auditLog(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: AuditLogQueryDto,
  ) {
    return this.admin.auditLog(user.id, query.limit);
  }
}

/**
 * Split out so the `@Roles(admin)` class gate above does not apply: this answers
 * "am I an admin?" for any signed-in user.
 */
@Controller('admin-access')
export class AdminAccessController {
  constructor(private readonly admin: AdminService) {}

  @Get()
  access(@CurrentUser() user: AuthenticatedUser) {
    return this.admin.access(user.id);
  }
}
