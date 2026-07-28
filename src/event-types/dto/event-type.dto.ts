import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { trim, trimLower } from '../../common/transforms';
import {
  EventKind,
  EventLocationType,
  QuestionType,
} from '../../generated/prisma/enums';

/**
 * Ranges mirror the Zod schema in the Lovable build, which is tighter than the
 * database CHECK constraints in several places (duration floors at 5 rather
 * than 1, buffers cap at 240, min notice at 7 days). Keeping the stricter
 * bounds means the API rejects the same inputs the original did.
 */
export class EventQuestionDto {
  @IsOptional()
  @IsString()
  id?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Transform(trim)
  label!: string;

  @IsEnum(QuestionType)
  qtype: QuestionType = QuestionType.text;

  /** Only meaningful for `select`; ignored otherwise. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  options?: string[];

  @IsBoolean()
  isRequired = false;

  @IsInt()
  @Min(0)
  @Max(100)
  position = 0;
}

export class CreateEventTypeDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Transform(trim)
  name!: string;

  @IsString()
  @Matches(/^[a-z0-9-]{2,60}$/, {
    message: 'Slug may contain only lowercase letters, numbers and dashes',
  })
  @Transform(trimLower)
  slug!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsString()
  @Matches(/^#[0-9a-fA-F]{6}$/, {
    message: 'Color must be a #RRGGBB hex value',
  })
  color = '#4f6bff';

  @IsInt()
  @Min(5)
  @Max(1440)
  durationMinutes!: number;

  @IsEnum(EventKind)
  kind: EventKind = EventKind.one_on_one;

  @IsEnum(EventLocationType)
  locationType!: EventLocationType;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  locationDetails?: string;

  @IsInt()
  @Min(0)
  @Max(240)
  bufferBeforeMin = 0;

  @IsInt()
  @Min(0)
  @Max(240)
  bufferAfterMin = 0;

  @IsInt()
  @Min(0)
  @Max(10080)
  minNoticeMin = 60;

  @IsInt()
  @Min(1)
  @Max(365)
  rollingDays = 60;

  @IsInt()
  @Min(5)
  @Max(120)
  slotIncrementMin = 15;

  @IsInt()
  @Min(1)
  @Max(100)
  capacity = 1;

  @IsBoolean()
  isActive = true;

  @IsBoolean()
  isHidden = false;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EventQuestionDto)
  questions?: EventQuestionDto[];
}
