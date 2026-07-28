import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { trim, trimLower } from '../../common/transforms';
import { IsTimezone } from '../../common/validators/is-timezone.validator';

export class SlotsQueryDto {
  /** Window start, ISO. Defaults to now when omitted. */
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  /** Window end, ISO. Defaults to the event type's rolling window. */
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;
}

export class BookingAnswerDto {
  @IsUUID()
  questionId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @Transform(trim)
  answer?: string;
}

export class CreateBookingDto {
  @IsISO8601({ strict: true })
  startsAt!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Transform(trim)
  inviteeName!: string;

  @IsEmail({}, { message: 'A valid email address is required' })
  @MaxLength(200)
  @Transform(trimLower)
  inviteeEmail!: string;

  @IsString()
  @IsTimezone()
  inviteeTimezone = 'UTC';

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @Transform(trim)
  notes?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => BookingAnswerDto)
  answers?: BookingAnswerDto[];
}

export class CancelBookingDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @Transform(trim)
  reason?: string;
}

export class RescheduleBookingDto {
  @IsISO8601({ strict: true })
  startsAt!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  @Transform(trim)
  reason?: string;
}
