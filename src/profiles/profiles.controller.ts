import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import type { AuthenticatedUser } from '../auth/auth.types';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UsernameQueryDto } from './dto/username-query.dto';
import { ProfilesService } from './profiles.service';

@Controller('profiles')
export class ProfilesController {
  constructor(private readonly profiles: ProfilesService) {}

  @Get('me')
  findOwn(@CurrentUser() user: AuthenticatedUser) {
    return this.profiles.findOwn(user.id);
  }

  @Patch('me')
  updateOwn(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.profiles.updateOwn(user.id, dto);
  }

  @Get('username-available')
  checkUsername(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: UsernameQueryDto,
  ) {
    return this.profiles.isUsernameAvailable(query.username, user.id);
  }

  /**
   * Public host lookup for the booking pages. Returns only the six columns the
   * original `public_profiles` view exposed — never `phone`.
   */
  @Public()
  @Get('public/:username')
  findPublic(@Param('username') username: string) {
    return this.profiles.findPublicByUsername(username);
  }
}
