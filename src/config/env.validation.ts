import { Type, plainToInstance } from 'class-transformer';
import {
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
