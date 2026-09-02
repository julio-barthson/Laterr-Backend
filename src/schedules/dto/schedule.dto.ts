import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsUUID,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

import { trim } from '../../common/transforms';
import { ScheduleCategory, ScheduleStatus } from '../../generated/prisma/enums';

/** Field limits mirror the Zod schema in the Lovable build. */
export class CreateScheduleDto {
  @IsEnum(ScheduleCategory)
  category!: ScheduleCategory;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Transform(trim)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsISO8601({ strict: true })
  startsAt!: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  location?: string;

  @IsOptional()
  @IsUrl({ require_protocol: true }, { message: 'meetingUrl must be a URL' })
  @MaxLength(1000)
  meetingUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  provider?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(6)
  currency?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  recipient?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  flightNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  teamName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  /**
   * A display hint only. It never restricted access in the original — the
   * policy that referenced it was a tautology and was later removed.
   */
  @IsOptional()
  @IsBoolean()
  confidential?: boolean;
}

export class UpdateScheduleStatusDto {
  @IsEnum(ScheduleStatus)
  status!: ScheduleStatus;
}

/**
 * Share a schedule into a workspace, or unshare it.
 *
 * Null is the un-share, and it has to be explicitly allowed rather than merely
 * optional — `@IsOptional()` skips validation for null as well as undefined,
 * which would let any junk through on the clearing path.
 */
export class SetScheduleWorkspaceDto {
  @IsUUID()
  @ValidateIf((_object, value) => value !== null)
  workspaceId!: string | null;
}
