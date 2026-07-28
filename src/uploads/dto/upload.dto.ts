import { Transform, Type } from 'class-transformer';
import { IsInt, IsString, Max, Min } from 'class-validator';

import { MAX_AVATAR_BYTES } from '../uploads.service';
import { trimLower } from '../../common/transforms';

export class PresignAvatarDto {
  /**
   * Bound into the signature, so R2 rejects an upload whose actual type differs.
   * The allowed set is checked in the service rather than here — it and the key's
   * file extension come from the same table, and splitting them would let the two
   * drift.
   */
  @Transform(trimLower)
  @IsString()
  contentType!: string;

  /** Exact byte length. R2 rejects a body that does not match it. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_AVATAR_BYTES)
  contentLength!: number;
}
