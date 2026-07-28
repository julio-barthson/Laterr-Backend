import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

import { trim } from '../../common/transforms';
import { IsTimezone } from '../../common/validators/is-timezone.validator';

/** One contiguous open window on one weekday, in minutes from local midnight. */
export class AvailabilityRuleDto {
  /** 0 = Sunday .. 6 = Saturday, matching the original's convention. */
  @IsInt()
  @Min(0)
  @Max(6)
  weekday!: number;

  @IsInt()
  @Min(0)
  @Max(1440)
  startMin!: number;

  @IsInt()
  @Min(1)
  @Max(1440)
  endMin!: number;
}

/**
 * Availability is a single default schedule per user, as in the original —
 * not a multi-schedule CRUD. Saving replaces the entire rule set.
 */
export class SaveAvailabilityDto {
  @IsString()
  @IsTimezone()
  timezone!: string;

  /**
   * Capped at 70. Ten windows a day is already far beyond what a real calendar
   * needs, and slot computation is O(days x rules).
   */
  @IsArray()
  @ArrayMaxSize(70)
  @ValidateNested({ each: true })
  @Type(() => AvailabilityRuleDto)
  rules!: AvailabilityRuleDto[];
}

export class UpsertDateOverrideDto {
  /** Calendar date, YYYY-MM-DD. Stored as a DATE — no timezone applies. */
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'theDate must be YYYY-MM-DD' })
  @Transform(trim)
  theDate!: string;

  @IsBoolean()
  isClosed = true;

  /** Ignored when isClosed is true. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1440)
  startMin?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  endMin?: number;
}
