import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  isMailjetConfigured,
  type EnvironmentVariables,
} from '../config/env.validation';
import type {
  MailjetSendRequest,
  MailjetSendResponse,
  SendEmailInput,
} from './mail.types';

const MAILJET_SEND_URL = 'https://api.mailjet.com/v3.1/send';

/** Mailjet is usually well under a second; this only bounds a hung socket. */
const SEND_TIMEOUT_MS = 10_000;

/**
 * Attempts for a message that opted into retrying — one initial try plus two
 * more. Beyond that the failure is almost never transient, and a longer chain
 * only delays the log line an operator needs to see.
 */
const MAX_ATTEMPTS = 3;

/** Exponential, so the two retries land ~1s and ~2s after the first failure. */
const RETRY_BASE_DELAY_MS = 1_000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  get isConfigured(): boolean {
    return isMailjetConfigured({
      MAILJET_API_PUBLIC_KEY: this.config.get('MAILJET_API_PUBLIC_KEY', {
        infer: true,
      }),
      MAILJET_API_PRIVATE_KEY: this.config.get('MAILJET_API_PRIVATE_KEY', {
        infer: true,
      }),
      SENDER_EMAIL_ADDRESS: this.config.get('SENDER_EMAIL_ADDRESS', {
        infer: true,
      }),
    });
  }

  get supportEmail(): string | undefined {
    return this.config.get('SUPPORT_EMAIL_ADDRESS', { infer: true });
  }

  /**
   * Send one message.
   *
   * Resolves `false` on failure rather than throwing. Every caller here is a
   * security flow where the HTTP response must not vary with delivery outcome:
   * if a bad recipient domain made `forgot-password` return 500 while a good
   * one returned 204, the endpoint would leak exactly the account existence its
   * uniform response exists to hide. Failures are logged for operators instead.
   */
  async send(input: SendEmailInput): Promise<boolean> {
    if (!this.isConfigured) {
      this.logUndeliverable(input);
      return false;
    }

    const attempts = input.retry ? MAX_ATTEMPTS : 1;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      const outcome = await this.attemptSend(input);

      if (outcome === 'sent') return true;

      // A permanent rejection — unvalidated sender, malformed recipient — will
      // fail identically every time. Retrying only delays the log line.
      if (outcome === 'permanent') break;

      if (attempt < attempts) {
        await delay(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1));
      }
    }

    this.logger.error(
      `Giving up on ${input.campaign} to ${maskEmail(input.to)} after ${attempts} attempt(s)`,
    );

    return false;
  }

  /**
   * One delivery attempt.
   *
   * The three outcomes exist so `send` can tell a failure worth repeating from
   * one that never will: `transient` is a timeout, a dropped socket, or a
   * Mailjet 5xx; `permanent` is anything Mailjet decided about the message
   * itself, which a retry cannot change.
   */
  private async attemptSend(
    input: SendEmailInput,
  ): Promise<'sent' | 'transient' | 'permanent'> {
    const from = this.config.get('SENDER_EMAIL_ADDRESS', { infer: true })!;
    const replyTo = input.replyTo ?? this.supportEmail;

    const payload: MailjetSendRequest = {
      Messages: [
        {
          From: { Email: from, Name: 'Laterr' },
          To: [{ Email: input.to, Name: input.toName }],
          ...(replyTo ? { ReplyTo: { Email: replyTo } } : {}),
          Subject: input.subject,
          TextPart: input.text,
          HTMLPart: input.html,
          // One-click unsubscribe. Both headers are required together: without
          // List-Unsubscribe-Post the client shows a mailto/link instead of a
          // native button, which is the thing that stops people reaching for
          // "report spam" to achieve the same end.
          ...(input.unsubscribeUrl
            ? {
                Headers: {
                  'List-Unsubscribe': `<${input.unsubscribeUrl}>`,
                  'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
                },
              }
            : {}),
          ...(input.attachments?.length
            ? {
                Attachments: input.attachments.map((attachment) => ({
                  ContentType: attachment.contentType,
                  Filename: attachment.filename,
                  Base64Content: Buffer.from(attachment.content).toString(
                    'base64',
                  ),
                })),
              }
            : {}),
          CustomCampaign: input.campaign,
        },
      ],
    };

    try {
      const response = await fetch(MAILJET_SEND_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Basic ${this.credentials()}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });

      if (!response.ok) {
        // Body, not just status: Mailjet puts the actionable part ("sender
        // not validated", "invalid recipient") in the payload.
        const detail = await response.text().catch(() => '');
        this.logger.error(
          `Mailjet rejected ${input.campaign} (HTTP ${response.status}): ${detail.slice(0, 500)}`,
        );

        // 429 included: the limit is per-window, so the next attempt may well
        // land. Everything in the 4xx range below it is about this message.
        const transient = response.status >= 500 || response.status === 429;

        return transient ? 'transient' : 'permanent';
      }

      const body = (await response.json()) as MailjetSendResponse;
      const result = body.Messages?.[0];

      // A 200 does not mean sent. Mailjet reports per-message outcomes inside
      // a successful envelope, so the status has to be read explicitly.
      if (result?.Status !== 'success') {
        const errors = result?.Errors?.map((e) => e.ErrorMessage).join('; ');
        this.logger.error(
          `Mailjet returned status "${result?.Status ?? 'unknown'}" for ${input.campaign}: ${errors ?? 'no detail'}`,
        );

        // Reaching a per-message status means the request itself was accepted
        // and Mailjet judged the message. That judgement does not change.
        return 'permanent';
      }

      this.logger.log(`Sent ${input.campaign} to ${maskEmail(input.to)}`);
      return 'sent';
    } catch (error) {
      // Everything thrown by fetch is a network-layer problem: DNS, TLS, a
      // reset connection, or the AbortSignal timeout. All worth another go.
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Mailjet request failed for ${input.campaign}: ${message}`,
      );

      return 'transient';
    }
  }

  private credentials(): string {
    const publicKey = this.config.get('MAILJET_API_PUBLIC_KEY', {
      infer: true,
    });
    const privateKey = this.config.get('MAILJET_API_PRIVATE_KEY', {
      infer: true,
    });

    return Buffer.from(`${publicKey}:${privateKey}`).toString('base64');
  }

  /**
   * Development fallback when Mailjet is unconfigured.
   *
   * Prints the plain-text part in full — which includes the reset link — so the
   * whole flow is exercisable locally without credentials. That is also why it
   * is gated on `isConfigured`: in any environment with real credentials this
   * never runs, and no token reaches the logs.
   */
  private logUndeliverable(input: SendEmailInput): void {
    this.logger.warn(
      `Mailjet is not configured — "${input.subject}" to ${input.to} was not sent.\n` +
        `Set MAILJET_API_PUBLIC_KEY, MAILJET_API_PRIVATE_KEY and SENDER_EMAIL_ADDRESS to enable delivery.\n` +
        `--- message ---\n${input.text}\n---------------`,
    );
  }
}

/** `a***@example.com` — enough to correlate a send, not enough to harvest. */
function maskEmail(email: string): string {
  const [local, domain] = email.split('@');

  if (!domain) return '***';

  return `${local.slice(0, 1)}***@${domain}`;
}
