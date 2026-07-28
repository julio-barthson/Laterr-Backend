import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

import { trim, trimLower } from '../../common/transforms';
import { IsTimezone } from '../../common/validators/is-timezone.validator';
import { PersonaType } from '../../generated/prisma/enums';

export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(40)
  @Matches(/^[a-z0-9_-]+$/, {
    message:
      'Username may contain only lowercase letters, numbers, hyphens and underscores',
  })
  @Transform(trimLower)
  username?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  @Transform(trim)
  displayName?: string;

  @IsOptional()
  @IsUrl({ require_protocol: true }, { message: 'avatarUrl must be a URL' })
  @MaxLength(500)
  avatarUrl?: string;

  @IsOptional()
  @IsEnum(PersonaType)
  persona?: PersonaType;

  /** Checked against the runtime's IANA tz database, not a regex. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @IsTimezone()
  timezone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  @Transform(trim)
  phone?: string;
}
