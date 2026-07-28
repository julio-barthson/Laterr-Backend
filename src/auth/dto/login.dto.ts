import { Transform } from 'class-transformer';
import { IsEmail, IsString, MaxLength } from 'class-validator';

import { trimLower } from '../../common/transforms';

export class LoginDto {
  @IsEmail({}, { message: 'A valid email address is required' })
  @MaxLength(200)
  @Transform(trimLower)
  email!: string;

  // No MinLength here on purpose: rejecting a short password at validation
  // time would distinguish "too short" from "wrong", which is a free signal
  // about stored credentials. Every wrong password gets the same 401.
  @IsString()
  @MaxLength(200)
  password!: string;
}
