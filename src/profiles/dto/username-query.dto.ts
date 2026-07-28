import { Transform } from 'class-transformer';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

import { trimLower } from '../../common/transforms';

export class UsernameQueryDto {
  @IsString()
  @MinLength(3)
  @MaxLength(40)
  @Matches(/^[a-z0-9_-]+$/, {
    message:
      'Username may contain only lowercase letters, numbers, hyphens and underscores',
  })
  @Transform(trimLower)
  username!: string;
}
