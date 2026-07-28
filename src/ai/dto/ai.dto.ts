import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { IsTimezone } from '../../common/validators/is-timezone.validator';
import { trim } from '../../common/transforms';

/**
 * One turn of the conversation.
 *
 * `content` is a string only. Anthropic's message format also accepts an array
 * of blocks (which is how image attachments arrive), but accepting arbitrary
 * block structures from the client would let a caller forge `tool_result` blocks
 * and put words in a tool's mouth. Images are carried separately and assembled
 * server-side.
 */
export class ChatMessageDto {
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @IsString()
  @MinLength(1)
  @MaxLength(20_000)
  content!: string;
}

export class ChatRequestDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ChatMessageDto)
  messages!: ChatMessageDto[];

  /**
   * Sent by the browser so "tomorrow at lunch" resolves in the user's zone
   * rather than the server's — the mistake the original made when it seeded
   * availability timezones from the server's `Intl`.
   */
  @IsOptional()
  @IsTimezone()
  timezone: string = 'UTC';
}

export class ParseScheduleDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  text!: string;

  /** The caller's clock, so relative dates resolve against it. */
  @IsOptional()
  @IsISO8601()
  now?: string;
}

export class DraftFollowupDto {
  @Transform(trim)
  @IsString()
  @MaxLength(60)
  category!: string;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  title!: string;

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(200)
  recipient?: string | null;

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(300)
  location?: string | null;
}

export class FollowupReplyDto {
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  context!: string;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  userReply!: string;
}
