import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/auth.types';
import { PresignAvatarDto } from './dto/upload.dto';
import { MAX_AVATAR_BYTES, UploadsService } from './uploads.service';

@Controller('uploads')
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  /** Lets the UI hide the avatar picker rather than offer a button that 503s. */
  @Get('capabilities')
  capabilities() {
    return {
      avatars: this.uploads.configured,
      maxBytes: MAX_AVATAR_BYTES,
    };
  }

  /**
   * Signs an upload for the caller's own avatar.
   *
   * POST rather than GET even though nothing is created here: the response is a
   * credential, and a GET would land in browser history, proxy logs, and any
   * Referer header the page later sends.
   */
  @Post('avatar')
  @HttpCode(200)
  presignAvatar(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: PresignAvatarDto,
  ) {
    return this.uploads.presignAvatar(
      user.id,
      dto.contentType,
      dto.contentLength,
    );
  }
}
