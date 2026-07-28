import {
  BadRequestException,
  Injectable,
  Logger,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** 25 MB, the cap the original applied to bound quota abuse. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

const ENDPOINT = 'https://api.openai.com/v1/audio/transcriptions';

/**
 * Speech to text.
 *
 * The original proxied `openai/gpt-4o-transcribe` through the Lovable gateway,
 * so OpenAI is the faithful choice rather than a new decision — it just talks to
 * them directly now. Claude has no transcription endpoint, so this is a second
 * vendor by necessity.
 *
 * Unset key means voice input is unavailable, not that the app is broken: the
 * route answers 503 and the UI hides the microphone.
 */
@Injectable()
export class TranscriptionService {
  private readonly logger = new Logger(TranscriptionService.name);
  private readonly apiKey: string | undefined;
  private readonly model: string;

  constructor(private readonly config: ConfigService) {
    this.apiKey = this.config.get<string>('OPENAI_API_KEY');
    this.model =
      this.config.get<string>('TRANSCRIBE_MODEL') ?? 'gpt-4o-transcribe';

    if (!this.apiKey) {
      this.logger.warn(
        'OPENAI_API_KEY is not set — voice input will answer 503.',
      );
    }
  }

  get configured(): boolean {
    return Boolean(this.apiKey);
  }

  async transcribe(file: {
    buffer: Buffer;
    mimetype: string;
    size: number;
  }): Promise<{ text: string }> {
    if (!this.apiKey) {
      throw new ServiceUnavailableException(
        'Voice input is not configured on this deployment.',
      );
    }

    if (file.size === 0) {
      throw new BadRequestException('The recording was empty.');
    }

    // Multer's own limit rejects this first; kept as a second check because the
    // limit lives in the controller and could drift.
    if (file.size > MAX_AUDIO_BYTES) {
      throw new PayloadTooLargeException('That recording is too large.');
    }

    const form = new FormData();
    form.append('model', this.model);
    form.append(
      'file',
      new Blob([new Uint8Array(file.buffer)], { type: file.mimetype }),
      `voice.${extensionFor(file.mimetype)}`,
    );

    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}` },
      body: form,
    });

    if (!response.ok) {
      const detail = await response.text();

      // The upstream body can carry the API key back in an error echo, so it is
      // logged and not returned.
      this.logger.error(`Transcription failed (${response.status}): ${detail}`);

      if (response.status === 429) {
        throw new ServiceUnavailableException(
          'Too many requests — try again in a moment.',
        );
      }

      throw new ServiceUnavailableException('Could not transcribe that audio.');
    }

    const body = (await response.json()) as { text?: string };

    return { text: body.text ?? '' };
  }
}

/**
 * OpenAI infers the format from the filename, so the extension has to match the
 * blob. Ported from the original's mapping.
 */
function extensionFor(mimetype: string): string {
  if (mimetype.includes('mp4')) return 'mp4';
  if (mimetype.includes('wav')) return 'wav';
  if (mimetype.includes('mpeg')) return 'mp3';
  if (mimetype.includes('ogg')) return 'ogg';

  return 'webm';
}
