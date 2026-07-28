import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

import { AppRole } from '../../generated/prisma/enums';
import { trim } from '../../common/transforms';

/**
 * `owner` is absent on purpose. The original's enum was
 * `["admin","member","executive_staff"]` — platform ownership is bootstrapped
 * from PLATFORM_OWNER_EMAIL and is not requestable.
 */
const REQUESTABLE = [AppRole.admin, AppRole.member, AppRole.executive_staff];

export class CreateRoleRequestDto {
  @IsIn(REQUESTABLE)
  requestedRole!: 'admin' | 'member' | 'executive_staff';

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string | null;
}

export class DecideRoleRequestDto {
  @IsIn(['approved', 'denied'])
  decision!: 'approved' | 'denied';

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}
