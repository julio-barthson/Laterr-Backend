import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CreateRoleRequestDto } from './dto/role-request.dto';
import { RolesService } from './roles.service';

/**
 * Self-service side of platform roles. Every route here is scoped to the
 * caller's own id — deciding requests lives on the admin controller.
 */
@Controller('roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get('access')
  access(@CurrentUser() user: AuthenticatedUser) {
    return this.roles.access(user.id);
  }

  @Get('mine')
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.roles.listMyRoles(user.id);
  }

  @Get('requests')
  requests(@CurrentUser() user: AuthenticatedUser) {
    return this.roles.listMyRequests(user.id);
  }

  @Post('requests')
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateRoleRequestDto,
  ) {
    return this.roles.create(user.id, dto);
  }

  @Delete('requests/:id')
  @HttpCode(204)
  async cancel(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.roles.cancel(user.id, id);
  }
}
