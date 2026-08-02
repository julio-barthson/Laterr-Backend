import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic, { APIError } from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';

import { AiToolsService } from './ai-tools.service';
import {
  addUsage,
  AiUsageService,
  emptyTotals,
  type TokenUsage,
  type UsageTotals,
} from './ai-usage.service';
import { AiUsageKind } from '../generated/prisma/enums';
import {
  CHAT_SYSTEM,
  FOLLOWUP_REPLY_SYSTEM,
  FOLLOWUP_SYSTEM,
  PARSE_SYSTEM,
} from './prompts';
import type { ChatMessageDto } from './dto/ai.dto';

/**
 * Hard ceiling on tool-calling rounds. The original used `stepCountIs(50)`;
 * 50 is kept, but note it counts *iterations*, and a paused server-tool turn
 * consumes one — see the pause_turn handling in `streamChat`.
 */
const MAX_ITERATIONS = 50;

const MAX_TOKENS = 8192;

/**
 * Cache breakpoint on the stable half of the prompt.
 *
 * The prefix renders as tools → system → messages, so a breakpoint on the first
 * system block covers the 30 tool schemas *and* the system prompt in one — the
 * per-request timezone block that follows it stays outside, which is the whole
 * reason the system prompt is split in two.
 *
 * A 1-hour TTL rather than the 5-minute default because this prefix is
 * byte-identical for every user on the deployment: the tool definitions carry
 * no actor id (`build(actorId)` closes over it in the `run` handlers, which are
 * never serialised), so one user's cache write is read by the next user's turn.
 * The 2x write premium pays for itself after two reads, and with the prefix
 * shared org-wide that happens almost immediately.
 */
const STATIC_CACHE: Anthropic.Beta.BetaCacheControlEphemeral = {
  type: 'ephemeral',
  ttl: '1h',
};

/**
 * Cache breakpoint on the conversation history.
 *
 * Covers tools + system + every turn so far. This is the one that matters
 * inside a single turn: the tool runner re-sends this whole prefix on every one
 * of its iterations, so without it a 20-iteration turn pays full input price
 * for the transcript twenty times over.
 *
 * Default 5-minute TTL — unlike the block above, this prefix is specific to one
 * conversation, and the reads that matter come seconds apart.
 */
const HISTORY_CACHE: Anthropic.Beta.BetaCacheControlEphemeral = {
  type: 'ephemeral',
};

/**
 * Shape `parse_schedule` returns. Constrained by the model rather than parsed
 * out of prose: the original asked for "ONLY valid minified JSON" in the prompt
 * and then `JSON.parse`d the reply, which fails whenever the model prefixes a
 * sentence.
 */
const ParsedSchedule = z.object({
  category: z.enum(['meeting', 'payment', 'flight', 'sports', 'task']),
  title: z.string(),
  description: z.string().nullable(),
  starts_at: z.string().describe('ISO 8601 with timezone offset'),
  ends_at: z.string().nullable(),
  location: z.string().nullable(),
  meeting_url: z.string().nullable(),
  provider: z.string().nullable(),
  amount: z.number().nullable(),
  currency: z.string().nullable(),
  recipient: z.string().nullable(),
  flight_no: z.string().nullable(),
  team_name: z.string().nullable(),
});

const DraftedFollowup = z.object({
  message: z.string(),
  quick_replies: z.array(z.string()).min(1).max(4),
});

/** One frame of the chat stream, as sent to the browser. */
export type ChatEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string }
  | { type: 'error'; message: string }
  | { type: 'done' };

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly client: Anthropic | null;
  private readonly model: string;

  constructor(
    private readonly config: ConfigService,
    private readonly tools: AiToolsService,
    private readonly usage: AiUsageService,
  ) {
    const apiKey = this.config.get<string>('ANTHROPIC_API_KEY');

    // Null rather than throwing at boot: the rest of Laterr works without AI,
    // and every route here answers 503 instead.
    this.client = apiKey ? new Anthropic({ apiKey }) : null;
    this.model = this.config.get<string>('AI_MODEL') ?? 'claude-opus-5';

    if (!this.client) {
      this.logger.warn(
        'ANTHROPIC_API_KEY is not set — AI routes will answer 503.',
      );
    }
  }

  get configured(): boolean {
    return this.client !== null;
  }

  private require(): Anthropic {
    if (!this.client) {
      throw new ServiceUnavailableException(
        'Laterr AI is not configured on this deployment.',
      );
    }

    return this.client;
  }

  /**
   * Streams a chat turn.
   *
   * Async generator rather than writing to the response directly, so the
   * transport (SSE) stays in the controller and this stays testable.
   */
  async *streamChat(
    actorId: string,
    messages: ChatMessageDto[],
    timezone: string,
  ): AsyncGenerator<ChatEvent> {
    // Accumulated across every iteration of the turn and written once at the
    // end. Declared outside the try so the `finally` can still bill whatever ran
    // before a failure or an abort.
    const totals: UsageTotals = emptyTotals();

    // Everything, including building the runner, sits inside the try.
    //
    // This is an async generator, so its body does not run until the caller's
    // first `next()` — by which point the SSE headers are already sent and no
    // exception filter can turn a throw into a status code. The caller would see
    // a dead socket rather than an error. Yielding an error frame instead means
    // the failure at least reaches the transcript.
    try {
      const runner = this.require().beta.messages.toolRunner({
        model: this.model,
        max_tokens: MAX_TOKENS,
        // Adaptive thinking rather than a token budget: budget_tokens is
        // rejected outright on Opus 5.
        thinking: { type: 'adaptive' },
        system: [
          // The breakpoint sits on this block, not the one after it: it marks
          // the *end* of the cached prefix, and everything stable — the tool
          // schemas and this prompt — is at or before it.
          { type: 'text', text: CHAT_SYSTEM, cache_control: STATIC_CACHE },
          // Appended separately so the long, stable prompt above stays a single
          // cacheable prefix while this line changes per request.
          {
            type: 'text',
            text: `The user's timezone is ${timezone}. The current time is ${new Date().toISOString()}.`,
          },
        ],
        messages: messages.map((message, index) => ({
          role: message.role,
          content:
            // Block form only on the final turn, which is the one that carries
            // the history breakpoint; the rest stay plain strings.
            index === messages.length - 1
              ? [
                  {
                    type: 'text' as const,
                    text: message.content,
                    cache_control: HISTORY_CACHE,
                  },
                ]
              : message.content,
        })),
        tools: [
          ...this.tools.build(actorId),
          // Anthropic's server-side research tools, replacing the original's
          // DuckDuckGo HTML scraper and hand-rolled SSRF allowlist. The scraper
          // broke on any DDG markup change, and the guard checked the hostname
          // without resolving it — so a public name pointing at 127.0.0.1
          // passed.
          { type: 'web_search_20260209', name: 'web_search', max_uses: 5 },
          { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 5 },
        ],
        max_iterations: MAX_ITERATIONS,
        stream: true,
      });

      for await (const stream of runner) {
        for await (const event of stream) {
          if (
            event.type === 'content_block_delta' &&
            event.delta.type === 'text_delta'
          ) {
            yield { type: 'text', text: event.delta.text };
          }

          // Surface tool activity so the UI can say what it is doing rather
          // than showing a silent pause while a tool runs.
          if (
            event.type === 'content_block_start' &&
            (event.content_block.type === 'tool_use' ||
              event.content_block.type === 'server_tool_use')
          ) {
            yield { type: 'tool', name: event.content_block.name };
          }
        }

        const message = await stream.finalMessage();

        // Every iteration is a separate billed request reporting only its own
        // tokens, so the turn's cost is the sum over the loop.
        addUsage(totals, message.usage);

        // The runner does not auto-resume a paused turn: it only continues after
        // a *client* tool returns a result, so a long server-tool turn would end
        // the loop silently and truncate the answer with no error at all. Push
        // the paused assistant turn back to continue it.
        if (message.stop_reason === 'pause_turn') {
          runner.pushMessages({ role: 'assistant', content: message.content });
        }
      }

      yield { type: 'done' };
    } catch (error) {
      // APIError is generic over its status/headers/body, and the caught value
      // widens them to `any`. Coercing the status here keeps the helper's input
      // an ordinary number instead of propagating that `any`.
      const message =
        error instanceof APIError
          ? this.describeApiError(Number(error.status))
          : 'Laterr AI could not finish that. Please try again.';

      this.logger.error(
        `Chat stream failed for ${actorId}`,
        error instanceof Error ? error.stack : String(error),
      );

      yield { type: 'error', message };
    } finally {
      // Runs on the happy path, on a failure, and on an abort — a generator
      // whose consumer breaks out of its `for await` gets `return()`d, which
      // unwinds through here. Tokens spent before the user navigated away were
      // still spent, so they are still billed.
      await this.usage.record(actorId, AiUsageKind.chat, this.model, totals);
    }
  }

  /**
   * Maps upstream failures onto something a user can act on. The original
   * special-cased 402 and 429 from the Lovable gateway; the same two matter
   * here, plus overload, which is the common one on a busy model.
   */
  private describeApiError(status: number): string {
    switch (status) {
      case 400:
        return 'That request was rejected — it may be too long. Try a shorter message.';
      case 401:
        return 'Laterr AI is misconfigured on this deployment.';
      case 402:
        return 'AI credits are exhausted. Please top up.';
      case 429:
        return 'Too many requests — try again in a moment.';
      case 529:
        return 'Laterr AI is overloaded right now. Try again shortly.';
      default:
        return 'Laterr AI could not finish that. Please try again.';
    }
  }

  /**
   * Natural language to a structured schedule. Ports `parseSchedule`.
   *
   * `betaZodOutputFormat` constrains the response to the schema, so there is no
   * JSON to parse and no "the model added a sentence" failure mode.
   */
  async parseSchedule(actorId: string, text: string, nowIso: string) {
    const client = this.require();

    const response = await client.beta.messages.parse({
      model: this.model,
      max_tokens: 2048,
      system: PARSE_SYSTEM,
      messages: [
        {
          role: 'user',
          content: `Current time: ${nowIso}\n\nRequest: ${text}`,
        },
      ],
      output_format: betaZodOutputFormat(ParsedSchedule),
    });

    // No cache breakpoint on this one or the two below: PARSE_SYSTEM is a few
    // hundred tokens, well under the 512-token minimum cacheable prefix, so a
    // breakpoint would buy the write premium and never produce a read.
    await this.meter(actorId, AiUsageKind.parse_schedule, response.usage);

    const parsed = response.parsed_output;

    if (!parsed) {
      throw new ServiceUnavailableException(
        'Could not understand that. Try being a bit more specific.',
      );
    }

    return parsed;
  }

  /** Ports `generateFollowup`. */
  async draftFollowup(
    actorId: string,
    input: {
      category: string;
      title: string;
      recipient?: string | null;
      location?: string | null;
    },
  ) {
    const client = this.require();

    const detail = [
      `Category: ${input.category}`,
      `Title: ${input.title}`,
      input.location ? `Location: ${input.location}` : null,
      input.recipient ? `With: ${input.recipient}` : null,
    ]
      .filter(Boolean)
      .join('\n');

    const response = await client.beta.messages.parse({
      model: this.model,
      max_tokens: 1024,
      system: FOLLOWUP_SYSTEM,
      messages: [{ role: 'user', content: `Event just ended.\n${detail}` }],
      output_format: betaZodOutputFormat(DraftedFollowup),
    });

    await this.meter(actorId, AiUsageKind.draft_followup, response.usage);

    const parsed = response.parsed_output;

    if (!parsed) {
      throw new ServiceUnavailableException("Couldn't generate a follow-up.");
    }

    return parsed;
  }

  /** Ports `respondFollowup`. */
  async replyToFollowup(actorId: string, context: string, userReply: string) {
    const response = await this.require().messages.create({
      model: this.model,
      max_tokens: 512,
      system: FOLLOWUP_REPLY_SYSTEM,
      messages: [
        {
          role: 'user',
          content: `Context: ${context}\nUser said: ${userReply}\n\nRespond warmly.`,
        },
      ],
    });

    await this.meter(actorId, AiUsageKind.followup_reply, response.usage);

    const text = response.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('')
      .trim();

    return { reply: text };
  }

  /**
   * Records a single-request operation's spend.
   *
   * The three one-shot routes above each make exactly one call, so folding and
   * writing collapse into one step — unlike `streamChat`, which accumulates
   * across iterations before it can write anything.
   */
  private async meter(
    actorId: string,
    kind: AiUsageKind,
    usage: TokenUsage | null,
  ): Promise<void> {
    const totals = emptyTotals();
    addUsage(totals, usage);

    await this.usage.record(actorId, kind, this.model, totals);
  }
}
