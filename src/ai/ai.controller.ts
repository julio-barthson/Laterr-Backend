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
import { AiUsageService } from './ai-usage.service';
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
    private readonly usage: AiUsageService,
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
   * Today's AI spend against the plan's allowance.
   *
   * Exposed so the UI can warn before a turn is refused rather than after —
   * the 403 from the gate is otherwise the first the user hears of a limit.
   */
  @Get('usage')
  quota(@CurrentUser() user: AuthenticatedUser) {
    return this.usage.quota(user.id);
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

    // Same reasoning as the check above, and the same reason it cannot live in
    // the service: `streamChat` is an async generator whose body does not run
    // until the first `next()`, by which point the headers are gone and a throw
    // can no longer become a 403. Refusing here gives the client a real status
    // code and a machine-readable `AI_DAILY_LIMIT` to branch on.
    await this.usage.assertWithinDailyLimit(user.id);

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

  // The three one-shot routes gate too. They are far cheaper than a chat turn,
  // but they are unauthenticated-by-plan model calls all the same, and leaving
  // them ungated would make them the obvious way around the chat limit.

  @Post('parse-schedule')
  async parseSchedule(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ParseScheduleDto,
  ) {
    await this.usage.assertWithinDailyLimit(user.id);

    return this.ai.parseSchedule(
      user.id,
      dto.text,
      dto.now ?? new Date().toISOString(),
    );
  }

  @Post('followups/draft')
  async draftFollowup(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: DraftFollowupDto,
  ) {
    await this.usage.assertWithinDailyLimit(user.id);

    return this.ai.draftFollowup(user.id, dto);
  }

  @Post('followups/reply')
  async replyToFollowup(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: FollowupReplyDto,
  ) {
    await this.usage.assertWithinDailyLimit(user.id);

    return this.ai.replyToFollowup(user.id, dto.context, dto.userReply);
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
