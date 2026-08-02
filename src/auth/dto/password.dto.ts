import { Transform } from 'class-transformer';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

import { trim, trimLower } from '../../common/transforms';

/** Kept in sync with RegisterDto — the floor must not differ by entry point. */
const MIN_PASSWORD_LENGTH = 12;

export class ForgotPasswordDto {
  @IsEmail({}, { message: 'A valid email address is required' })
  @MaxLength(200)
  @Transform(trimLower)
  email!: string;
}

export class ResetPasswordDto {
  /**
   * The raw token from the emailed link. Not validated for shape beyond
   * length: a malformed token and an unknown one must be indistinguishable in
   * the response, and a format-specific 400 would separate them.
   */
  @IsString()
  @MaxLength(200)
  @Transform(trim)
  token!: string;

  @IsString()
  @MinLength(MIN_PASSWORD_LENGTH, {
    message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters`,
  })
  @MaxLength(200)
  password!: string;
}

export class ChangePasswordDto {
  /**
   * Required even though the caller is already authenticated. It is what makes
   * this a re-authentication rather than a session capability: an attacker at
   * an unlocked laptop should not be able to lock out the owner.
   */
  @IsString()
  @MaxLength(200)
  currentPassword!: string;

  @IsString()
  @MinLength(MIN_PASSWORD_LENGTH, {
    message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters`,
  })
  @MaxLength(200)
  newPassword!: string;
}

export class VerifyEmailDto {
  @IsString()
  @MaxLength(200)
  @Transform(trim)
  token!: string;
}
