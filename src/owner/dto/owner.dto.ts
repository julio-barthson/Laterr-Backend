import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  Length,
  MaxLength,
} from 'class-validator';

import { trim } from '../../common/transforms';

/** Matches the original's `["info","success","warn","danger"]`. */
const VARIANTS = ['info', 'success', 'warn', 'danger'] as const;
export type BannerVariant = (typeof VARIANTS)[number];

export class UpdatePlatformSettingsDto {
  @IsOptional()
  @IsBoolean()
  maintenanceMode?: boolean;

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(500)
  maintenanceMessage?: string | null;

  @IsOptional()
  @IsBoolean()
  broadcastActive?: boolean;

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(200)
  broadcastTitle?: string | null;

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  broadcastBody?: string | null;

  @IsOptional()
  @IsIn(VARIANTS)
  broadcastVariant?: BannerVariant;
}

export class UpsertFeatureFlagDto {
  @Transform(trim)
  @IsString()
  @Length(1, 64)
  key!: string;

  @IsBoolean()
  enabled!: boolean;

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;
}

export class CreateAnnouncementDto {
  @Transform(trim)
  @IsString()
  @Length(1, 200)
  title!: string;

  @Transform(trim)
  @IsString()
  @Length(1, 2000)
  body!: string;

  @IsOptional()
  @IsIn(VARIANTS)
  variant: BannerVariant = 'info';

  @IsOptional()
  @IsBoolean()
  active = true;

  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;
}

export class SetAnnouncementActiveDto {
  @IsBoolean()
  active!: boolean;
}

export class AuditLogQueryDto {
  @Type(() => Number)
  @IsOptional()
  limit = 200;
}
