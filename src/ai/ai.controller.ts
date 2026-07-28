import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Res,
  ServiceUnavailableException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/auth.types';
import { AiService } from './ai.service';
import { MAX_AUDIO_BYTES, TranscriptionService } from './transcription.service';
import {
  ChatRequestDto,
  DraftFollowupDto,
  FollowupReplyDto,
  ParseScheduleDto,
} from './dto/ai.dto';

@Controller('ai')
export class AiController {
  constructor(
    private readonly ai: AiService,
    private readonly transcription: TranscriptionService,
  ) {}

  /** Lets the UI hide what this deployment cannot do, rather than 503ing at it. */
  @Get('capabilities')
  capabilities() {
    return {
      chat: this.ai.configured,
      voice: this.transcription.configured,
    };
  }

  /**
   * Streaming chat, as Server-Sent Events.
   *
   * SSE rather than a raw chunked body: the browser needs framing to tell a
   * text delta from a tool notification from a mid-stream error, and EventSource
   * framing is the cheapest thing that provides it.
   *
   * Errors after the first byte cannot become an HTTP status — the 200 is
   * already sent — so `streamChat` yields an `error` frame instead of throwing
   * and the client renders it in the transcript.
   */
  @Post('chat')
  async chat(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChatRequestDto,
    @Res() response: Response,
  ): Promise<void> {
    // Checked before a single byte is written. Once the 200 and the SSE headers
    // are out, an exception can no longer become a status code — the filter
    // tries to respond on a sent response, the socket dies, and the client sees
    // no HTTP response at all rather than a 503.
    if (!this.ai.configured) {
      throw new ServiceUnavailableException(
        'Laterr AI is not configured on this deployment.',
      );
    }

    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // Nginx buffers proxied responses by default, which would hold the whole
      // stream until the turn ends and defeat the point.
      'X-Accel-Buffering': 'no',
    });

    // A client that navigates away mid-turn should stop the work, not keep
    // burning tokens into a socket nobody is reading.
    let aborted = false;
    response.on('close', () => {
      aborted = true;
    });

    for await (const event of this.ai.streamChat(
      user.id,
      dto.messages,
      dto.timezone,
    )) {
      if (aborted) {
        break;
      }

      response.write(`data: ${JSON.stringify(event)}\n\n`);
    }

    response.end();
  }

  @Post('parse-schedule')
  parseSchedule(@Body() dto: ParseScheduleDto) {
    return this.ai.parseSchedule(dto.text, dto.now ?? new Date().toISOString());
  }

  @Post('followups/draft')
  draftFollowup(@Body() dto: DraftFollowupDto) {
    return this.ai.draftFollowup(dto);
  }

  @Post('followups/reply')
  replyToFollowup(@Body() dto: FollowupReplyDto) {
    return this.ai.replyToFollowup(dto.context, dto.userReply);
  }

  /**
   * Voice note to text. Authenticated because it proxies a metered API and
   * would otherwise be an open credit drain — the reason the original gave too.
   */
  @Post('transcribe')
  @UseInterceptors(
    FileInterceptor('audio', { limits: { fileSize: MAX_AUDIO_BYTES } }),
  )
  transcribe(@UploadedFile() file?: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException('No audio was uploaded.');
    }

    return this.transcription.transcribe({
      buffer: file.buffer,
      mimetype: file.mimetype || 'audio/webm',
      size: file.size,
    });
  }
}
