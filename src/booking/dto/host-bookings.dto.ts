import { Transform, Type } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsISO8601,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  IsUrl,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import { trim, trimLower } from '../../common/transforms';
import { BookingStatus } from '../../generated/prisma/enums';

export class ListBookingsQueryDto {
  @IsOptional()
  @IsIn(['upcoming', 'past', 'cancelled', 'all'])
  tab?: 'upcoming' | 'past' | 'cancelled' | 'all';

  @IsOptional()
  @IsUUID()
  eventTypeId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5000)
  limit?: number;
}

export class SetBookingStatusDto {
  @IsEnum(BookingStatus)
  status!: BookingStatus;
}

export class SetMeetingUrlDto {
  /**
   * Nullable so a host can clear it. `@IsOptional()` alone would treat an
   * explicit null as "not provided".
   */
  @IsOptional()
  @IsUrl({ require_protocol: true }, { message: 'meetingUrl must be a URL' })
  @MaxLength(1000)
  meetingUrl?: string | null;
}

export class AddBookingNoteDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @Transform(trim)
  notes?: string | null;
}

export class RespondToRequestDto {
  @IsIn(['accept', 'decline'])
  action!: 'accept' | 'decline';
}

/** Public "request a time" submission. Mirrors the anon INSERT policy's checks. */
export class CreateBookingRequestDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Transform(trim)
  guestName!: string;

  @IsEmail({}, { message: 'A valid email address is required' })
  @MinLength(3)
  @MaxLength(200)
  @Transform(trimLower)
  guestEmail!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @Transform(trim)
  message?: string;

  @IsISO8601({ strict: true })
  preferredAt!: string;
}
