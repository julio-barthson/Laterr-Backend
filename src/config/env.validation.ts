import { Transform, Type, plainToInstance } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  MinLength,
  validateSync,
} from 'class-validator';

export enum NodeEnv {
  Development = 'development',
  Production = 'production',
  Test = 'test',
}

/**
 * Every value the API needs from the environment. Anything listed here without
 * `@IsOptional()` will crash the process at boot if it is missing, so a
 * misconfigured deploy fails immediately instead of at the first request that
 * happens to touch the missing value.
 */
export class EnvironmentVariables {
  @IsEnum(NodeEnv)
  @IsOptional()
  NODE_ENV: NodeEnv = NodeEnv.Development;

  // Everything in process.env is a string. `enableImplicitConversion` alone is
  // not enough here — it relies on emitted design:type metadata, which is not
  // reliable for a field with an initializer and no explicit annotation. The
  // explicit @Type is what actually does the coercion.
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number = 8000;

  /** Neon pooled connection (-pooler host). Used by the app at runtime. */
  @IsString()
  DATABASE_URL!: string;

  /**
   * Neon direct connection. Prisma Migrate needs advisory locks that PgBouncer
   * cannot hold, so migrations must not go through the pooled host.
   */
  @IsString()
  DATABASE_URL_UNPOOLED!: string;

  /** Origin allowed to send credentialed requests. */
  @IsString()
  FRONTEND_URL = 'http://localhost:3000';

  // --- Auth -----------------------------------------------------------------

  /**
   * Separate secrets per token type on purpose: if the access secret ever
   * leaks, an attacker can mint short-lived access tokens but cannot mint
   * refresh tokens and so cannot establish a durable session.
   */
  @IsString()
  @MinLength(32, {
    message: 'JWT_ACCESS_SECRET must be at least 32 characters',
  })
  JWT_ACCESS_SECRET!: string;

  @IsString()
  @MinLength(32, {
    message: 'JWT_REFRESH_SECRET must be at least 32 characters',
  })
  JWT_REFRESH_SECRET!: string;

  /** Any `ms`-style duration string accepted by @nestjs/jwt. */
  @IsString()
  JWT_ACCESS_TTL = '15m';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  JWT_REFRESH_TTL_DAYS = 7;

  /**
   * Replaces the hardcoded email that the original handle_new_user trigger
   * used to grant owner+admin. Optional: leave unset and no account is
   * auto-promoted.
   */
  @IsString()
  @IsOptional()
  PLATFORM_OWNER_EMAIL?: string;

  // --- Google OAuth (optional) ---------------------------------------------
  // All three must be present for Google sign-in to register. If any is
  // missing the strategy is skipped and the app still boots — password login
  // keeps working, so local development needs no Google credentials.

  @IsString()
  @IsOptional()
  GOOGLE_CLIENT_ID?: string;

  @IsString()
  @IsOptional()
  GOOGLE_CLIENT_SECRET?: string;

  @IsString()
  @IsOptional()
  GOOGLE_CALLBACK_URL?: string;

  /**
   * Where Google returns a host after they consent to calendar access.
   *
   * Separate from GOOGLE_CALLBACK_URL because the two flows are different:
   * that one authenticates a visitor, this one attaches a calendar to an
   * already-signed-in account and asks for a different scope. Both URIs must be
   * registered on the Google Cloud credential.
   */
  @IsString()
  @IsOptional()
  GOOGLE_CALENDAR_CALLBACK_URL?: string;

  /**
   * 32-byte key encrypting stored OAuth tokens, as base64 or 64 hex characters.
   *
   * Optional so the app boots without it — calendar connections simply refuse
   * to open. It must never be rotated casually: every stored token becomes
   * unreadable, and every host has to reconnect.
   *
   *   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   */
  @IsString()
  @IsOptional()
  TOKEN_ENCRYPTION_KEY?: string;

  // --- AI -------------------------------------------------------------------

  /**
   * Optional so the app still boots without it: every AI route answers 503
   * rather than crashing the process, exactly like Google OAuth. That keeps
   * scheduling — the whole rest of the product — working on a deploy with no
   * AI credentials.
   */
  @IsString()
  @IsOptional()
  ANTHROPIC_API_KEY?: string;

  @IsString()
  AI_MODEL = 'claude-opus-5';

  /**
   * Speech-to-text. The original proxied `openai/gpt-4o-transcribe` through the
   * Lovable gateway; this talks to OpenAI directly. Claude has no transcription
   * endpoint, so this is a second vendor by necessity, and voice input is simply
   * unavailable when it is unset.
   */
  @IsString()
  @IsOptional()
  OPENAI_API_KEY?: string;

  @IsString()
  TRANSCRIBE_MODEL = 'gpt-4o-transcribe';

  // --- Cloudflare R2 (optional) ---------------------------------------------
  // All five must be present for uploads to work. Missing any one leaves the
  // upload route answering 503 and the avatar picker hidden, exactly like
  // Google OAuth and the AI routes — the app still boots and everything else
  // works.

  @IsString()
  @IsOptional()
  R2_ACCOUNT_ID?: string;

  @IsString()
  @IsOptional()
  R2_ACCESS_KEY_ID?: string;

  @IsString()
  @IsOptional()
  R2_SECRET_ACCESS_KEY?: string;

  @IsString()
  @IsOptional()
  R2_BUCKET?: string;

  /**
   * Where objects are served from — an r2.dev subdomain or a custom domain
   * bound to the bucket. Kept separate from the S3 endpoint because the S3 API
   * host is credentialed and must never be handed to a browser.
   */
  @IsString()
  @IsOptional()
  R2_PUBLIC_URL?: string;

  // --- Mailjet (optional) ---------------------------------------------------
  // Transactional email: password resets, email verification, security
  // notices. Same degradation contract as Google/R2/AI — missing credentials
  // leave the app booting and every other feature working. What changes is
  // that MailService logs the message (link included) instead of sending it,
  // so the reset flow stays testable locally without credentials.

  @IsString()
  @IsOptional()
  MAILJET_API_PUBLIC_KEY?: string;

  @IsString()
  @IsOptional()
  MAILJET_API_PRIVATE_KEY?: string;

  /**
   * The From: address. Mailjet rejects a send outright unless this exact
   * address (or its domain) is validated in the account, so it is not
   * interchangeable with the support address below.
   */
  @IsEmail()
  @IsOptional()
  SENDER_EMAIL_ADDRESS?: string;

  /** Reply-To on user-facing mail, and shown in email footers. */
  @IsEmail()
  @IsOptional()
  SUPPORT_EMAIL_ADDRESS?: string;

  /** Destination for internal/operational notices. Never shown to users. */
  @IsEmail()
  @IsOptional()
  ADMIN_EMAIL_ADDRESS?: string;

  @IsString()
  @IsOptional()
  SUPPORT_PHONE_NUMBER?: string;

  /**
   * How long a password-reset link stays valid. Short by design: the link is a
   * bearer credential sitting in an inbox, and a stale one is pure risk.
   */
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(1440)
  PASSWORD_RESET_TTL_MINUTES = 60;

  /**
   * Longer than the reset window on purpose. A verification link that expires
   * while someone is away from their desk costs them nothing but a re-send,
   * whereas an expired reset link strands a locked-out user.
   */
  @Type(() => Number)
  @IsInt()
  @Min(60)
  @Max(20160)
  EMAIL_VERIFICATION_TTL_MINUTES = 1440;

  // --- Booking reminders ----------------------------------------------------

  /**
   * How far ahead of a booking its reminder goes out. 24 hours by default,
   * which is what every comparable product sends.
   *
   * Exactly one reminder per booking, because `Booking.reminderSentAt` is a
   * single column and is what makes the send idempotent. A second reminder (the
   * usual pairing is 24h and 1h) needs another column to track it — one column
   * cannot record two independent sends without re-sending the first on every
   * sweep.
   */
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(10080)
  BOOKING_REMINDER_LEAD_MINUTES = 1440;

  // --- Personal schedule reminders ------------------------------------------

  /**
   * How far ahead of a personal schedule its reminder goes out.
   *
   * Shorter than the booking default: a booking is an appointment with someone
   * else and wants a day's warning, whereas "rent is due" or "flight at 6" is
   * most useful the hour before.
   */
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(10080)
  SCHEDULE_REMINDER_LEAD_MINUTES = 60;

  @Transform(({ value }) => value !== 'false' && value !== false)
  @IsBoolean()
  SCHEDULE_REMINDERS_ENABLED = true;

  /**
   * Emails the post-event AI check-in rather than leaving it in the app.
   *
   * Off by default, unlike everything else here. It is the only email whose
   * body is model-generated, and turning it on should be a deliberate decision
   * rather than something a deploy inherits.
   */
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  CHECKIN_EMAILS_ENABLED = false;

  /**
   * How many days before a renewal charge the advance notice goes out.
   *
   * Seven is the usual figure, and comfortably inside the notice periods that
   * UK and EU subscription rules expect for an auto-renewing plan.
   */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  RENEWAL_REMINDER_LEAD_DAYS = 7;

  /**
   * Turns the reminder sweep off entirely. Set false on any instance that
   * should not run background jobs — a worker split, or a local machine you do
   * not want mailing real invitees.
   */
  @Transform(({ value }) => value !== 'false' && value !== false)
  @IsBoolean()
  BOOKING_REMINDERS_ENABLED = true;

  /**
   * Turns the post-event AI check-in sweep off entirely.
   *
   * Separate from BOOKING_REMINDERS_ENABLED because this one spends money:
   * every follow-up is a model call, so an instance may reasonably want
   * reminders without check-ins.
   */
  // --- Billing ---------------------------------------------------------------
  // Both processors are optional: without keys the checkout route answers 503
  // and the pricing page hides the buy buttons, same as every other
  // integration here. Per-tier price ids are read straight from process.env by
  // priceEnvKey() rather than declared individually — there are twelve of them
  // (2 processors x 3 tiers x 2 intervals) and listing each would be noise.

  @IsString()
  @IsOptional()
  STRIPE_SECRET_KEY?: string;

  /**
   * Separate from the secret key: Stripe signs webhooks with a per-endpoint
   * secret, shown once when the endpoint is created in the dashboard.
   */
  @IsString()
  @IsOptional()
  STRIPE_WEBHOOK_SECRET?: string;

  /**
   * Paystack signs webhooks with this same key — it has no separate webhook
   * secret, which is why the key alone is enough to mark it configured.
   */
  @IsString()
  @IsOptional()
  PAYSTACK_SECRET_KEY?: string;

  /**
   * Turns off the sweep that drops cancelled subscriptions to trial at the end
   * of their paid period. Off means cancellations never take effect, so this is
   * only for an instance that should run no background jobs at all.
   */
  @Transform(({ value }) => value !== 'false' && value !== false)
  @IsBoolean()
  SUBSCRIPTION_SWEEP_ENABLED = true;

  @Transform(({ value }) => value !== 'false' && value !== false)
  @IsBoolean()
  FOLLOWUPS_ENABLED = true;

  /**
   * How far back the sweep will reach for events it has not greeted yet.
   *
   * Without a floor, enabling the feature on an existing database would draft a
   * check-in for every schedule ever completed and mail the user a wall of
   * them. A day is long enough to survive a short outage.
   */
  @Type(() => Number)
  @IsInt()
  @Min(30)
  @Max(10080)
  FOLLOWUP_MAX_AGE_MINUTES = 1440;
}

/** True only when every R2 variable is configured. */
export function isR2Configured(env: {
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_BUCKET?: string;
  R2_PUBLIC_URL?: string;
}): boolean {
  return Boolean(
    env.R2_ACCOUNT_ID &&
    env.R2_ACCESS_KEY_ID &&
    env.R2_SECRET_ACCESS_KEY &&
    env.R2_BUCKET &&
    env.R2_PUBLIC_URL,
  );
}

/**
 * True only when Mailjet can actually send: both keys plus a From: address.
 *
 * SUPPORT_EMAIL_ADDRESS is deliberately excluded — it only affects Reply-To and
 * footer copy, and a missing one should degrade the email's contents, not
 * silently disable password resets for the whole deployment.
 */
export function isMailjetConfigured(env: {
  MAILJET_API_PUBLIC_KEY?: string;
  MAILJET_API_PRIVATE_KEY?: string;
  SENDER_EMAIL_ADDRESS?: string;
}): boolean {
  return Boolean(
    env.MAILJET_API_PUBLIC_KEY &&
    env.MAILJET_API_PRIVATE_KEY &&
    env.SENDER_EMAIL_ADDRESS,
  );
}

/** True only when all three Google variables are configured. */
export function isGoogleOAuthConfigured(env: {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_CALLBACK_URL?: string;
}): boolean {
  return Boolean(
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_CALLBACK_URL,
  );
}

export function validateEnv(config: Record<string, unknown>) {
  const parsed = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });

  const errors = validateSync(parsed, { skipMissingProperties: false });

  if (errors.length > 0) {
    const detail = errors
      .map((error) => {
        const constraints = Object.values(error.constraints ?? {}).join(', ');
        return `  - ${error.property}: ${constraints || 'invalid'}`;
      })
      .join('\n');

    throw new Error(
      `Invalid environment configuration:\n${detail}\n\n` +
        'Copy .env.example to .env and fill in the missing values.',
    );
  }

  return parsed;
}
