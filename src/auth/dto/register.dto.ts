import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

import { trim, trimLower } from '../../common/transforms';

export class RegisterDto {
  @IsEmail({}, { message: 'A valid email address is required' })
  @MaxLength(200)
  @Transform(trimLower)
  email!: string;

  /**
   * Length is the control that matters; composition rules push people toward
   * predictable substitutions. 12 is the floor, 200 the ceiling so a very long
   * input cannot be used to burn CPU in argon2.
   */
  @IsString()
  @MinLength(12, { message: 'Password must be at least 12 characters' })
  @MaxLength(200)
  password!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  @Transform(trim)
  displayName?: string;

  /**
   * Optional at signup. Mirrors handle_new_user: lowercased and trimmed, and
   * silently dropped if taken so registration never fails on a username clash.
   */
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
  @MaxLength(40)
  @Transform(trim)
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;
}
