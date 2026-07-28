import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

import { trim } from '../../common/transforms';

export class CreateFollowupDto {
  @IsUUID()
  scheduleId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  @Transform(trim)
  message!: string;

  /** The three suggested replies the UI offers alongside the message. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  quickReplies?: string[];
}

export class ReplyFollowupDto {
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  @Transform(trim)
  userReply!: string;

  /**
   * Laterr's warm response, saved alongside the reply it answers.
   *
   * The column existed from the start but nothing ever wrote it: the original's
   * check-in UI generated a reply, rendered it, and dropped it on navigation.
   */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @Transform(trim)
  aiReply?: string;
}
