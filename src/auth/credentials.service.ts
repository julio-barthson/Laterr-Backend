import {
  BadRequestException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as argon2 from 'argon2';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import type { EnvironmentVariables } from '../config/env.validation';
import { MailService } from '../mail/mail.service';
import {
  emailVerificationEmail,
  passwordChangedEmail,
  passwordResetEmail,
} from '../mail/templates';
import { AccountMailService } from '../mail/account-mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { ARGON2_OPTIONS } from './auth.service';
import { describeDevice, deviceKey } from './device';
import type { AuthenticatedUser } from './auth.types';
import { TokenService } from './token.service';

/**
 * 32 bytes of CSPRNG output, base64url-encoded to 43 characters. Far past the
 * point where guessing is the weak link, and URL-safe without escaping — a
 * token that needs percent-encoding gets mangled by the more enthusiastic email
 * clients.
 */
const TOKEN_BYTES = 32;

export interface ResetTokenState {
  valid: boolean;
  /** Masked, so the reset page can say who it is for without exposing it. */
  email?: string;
}

@Injectable()
export class CredentialsService {
  private readonly logger = new Logger(CredentialsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly mail: MailService,
    private readonly accountMail: AccountMailService,
    private readonly tokens: TokenService,
  ) {}

  /**
   * SHA-256, matching TokenService.hash and for the same reason: these tokens
   * carry 256 bits of entropy already, so key stretching buys nothing. What
   * hashing buys is that a leaked table cannot be replayed.
   */
  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private generateToken(): string {
    return randomBytes(TOKEN_BYTES).toString('base64url');
  }

  /**
   * Send without blocking the response.
   *
   * This is a security control, not just a latency one. `requestPasswordReset`
   * must take the same observable time for a known and an unknown address; if
   * it awaited Mailjet, the known branch would run hundreds of milliseconds
   * longer than the unknown one and hand back by timing precisely the account
   * enumeration the uniform response exists to prevent.
   *
   * `MailService.send` resolves rather than rejects on failure, so the catch
   * here is for genuinely unexpected throws — it exists so one can never
   * surface as an unhandled rejection and take the process down.
   */
  private dispatch(send: Promise<boolean>, label: string): void {
    void send.catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to dispatch ${label}: ${message}`);
    });
  }

  private get frontendUrl(): string {
    return this.config.get('FRONTEND_URL', { infer: true }).replace(/\/$/, '');
  }

  private resetUrl(token: string): string {
    return `${this.frontendUrl}/auth/reset?token=${encodeURIComponent(token)}`;
  }

  private verifyUrl(token: string): string {
    return `${this.frontendUrl}/auth/verify?token=${encodeURIComponent(token)}`;
  }

  private get resetTtlMinutes(): number {
    return this.config.get('PASSWORD_RESET_TTL_MINUTES', { infer: true });
  }

  private get verificationTtlMinutes(): number {
    return this.config.get('EMAIL_VERIFICATION_TTL_MINUTES', { infer: true });
  }

  // --- Password reset ------------------------------------------------------

  /**
   * Begin a password reset.
   *
   * Returns void in every branch — unknown address, known address, mail
   * failure. The controller answers identically regardless, because a response
   * that differs by account existence turns this endpoint into an email
   * enumeration oracle, which is the standard way a "harmless" reset form leaks
   * a user list.
   *
   * A Google-only account (`passwordHash` is null) is treated like any other:
   * the link goes to the address Google itself verified, so honouring it sets a
   * password rather than stranding a user who has lost their Google login.
   */
  async requestPasswordReset(email: string, ipAddress?: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        profile: { select: { displayName: true } },
      },
    });

    if (!user) {
      // Deliberately silent. Logged at debug only — an info-level log of every
      // miss would hand the same enumeration to anyone reading log output.
      this.logger.debug(`Password reset requested for unknown address`);
      return;
    }

    const token = this.generateToken();
    const expiresAt = new Date(Date.now() + this.resetTtlMinutes * 60_000);

    // Invalidate outstanding tokens first: without this, every request leaves
    // another live credential in another inbox copy, and the oldest link keeps
    // working long after the user has moved on.
    await this.prisma.$transaction([
      this.prisma.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: new Date() },
      }),
      this.prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: this.hash(token),
          expiresAt,
          ipAddress,
        },
      }),
    ]);

    this.dispatch(
      this.mail.send({
        to: user.email,
        toName: user.profile?.displayName ?? undefined,
        ...passwordResetEmail({
          resetUrl: this.resetUrl(token),
          expiresInMinutes: this.resetTtlMinutes,
          supportEmail: this.mail.supportEmail,
        }),
      }),
      'password reset email',
    );
  }

  /**
   * Whether a reset link is still usable, for the page to check before asking
   * the user to type a new password twice.
   *
   * Returns a masked address on success. Enough for "resetting the password for
   * a***@example.com" — which confirms the user opened the right link — without
   * printing a full address onto a screen reachable by anyone holding the URL.
   */
  async inspectResetToken(token: string): Promise<ResetTokenState> {
    const record = await this.findLiveResetToken(token);

    if (!record) return { valid: false };

    return { valid: true, email: maskEmail(record.user.email) };
  }

  /**
   * Complete a reset. Returns the user so the caller can issue a session — the
   * token proved control of the inbox, which is the same thing a login proves.
   */
  async resetPassword(
    token: string,
    newPassword: string,
  ): Promise<AuthenticatedUser> {
    const record = await this.findLiveResetToken(token);

    if (!record) {
      throw new BadRequestException(
        'This reset link is invalid or has expired. Request a new one.',
      );
    }

    const passwordHash = await argon2.hash(newPassword, ARGON2_OPTIONS);

    await this.prisma.$transaction([
      this.prisma.passwordResetToken.update({
        where: { id: record.id },
        data: { usedAt: new Date() },
      }),
      this.prisma.user.update({
        where: { id: record.userId },
        data: {
          passwordHash,
          // Reaching this point required opening mail at that address, which
          // is exactly what verification asks for. Marking it here means a
          // recovering user is not then nagged to prove the same thing again.
          emailVerifiedAt: record.user.emailVerifiedAt ?? new Date(),
          // Kills every access token minted before now. Revoking refresh
          // tokens alone would leave the attacker's current access token
          // working until it expired — see JwtStrategy.
          sessionsValidFrom: new Date(),
        },
      }),
    ]);

    // Order matters: revoke first, then let the controller issue. Anything
    // still holding a session from before the reset — including whoever
    // prompted it — is signed out.
    await this.tokens.revokeAllForUser(record.userId);

    await this.notifyPasswordChanged(record.userId);

    return {
      id: record.user.id,
      email: record.user.email,
      roles: record.user.roles.map((r) => r.role),
    };
  }

  /**
   * Change the password of an already-authenticated user.
   *
   * Also the path by which a Google-only account gains its first password, so a
   * null `passwordHash` is not an error — it means there is no current password
   * to check.
   */
  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, passwordHash: true },
    });

    if (!user) {
      throw new UnauthorizedException('Account not found');
    }

    if (user.passwordHash) {
      const valid = await argon2
        .verify(user.passwordHash, currentPassword)
        .catch(() => false);

      if (!valid) {
        throw new UnauthorizedException('Current password is incorrect');
      }
    }

    const passwordHash = await argon2.hash(newPassword, ARGON2_OPTIONS);

    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash, sessionsValidFrom: new Date() },
    });

    await this.tokens.revokeAllForUser(userId);
    await this.notifyPasswordChanged(userId);
  }

  /**
   * Find a reset token that is live: exists, unused, unexpired.
   *
   * The lookup is by hash, so the raw token never touches a query. `usedAt` and
   * `expiresAt` are checked in code rather than in the WHERE clause so a used
   * or expired row is still distinguishable in logs from one that never
   * existed — the caller collapses both into the same message.
   */
  private async findLiveResetToken(token: string) {
    if (!token) return null;

    const record = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash: this.hash(token) },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            emailVerifiedAt: true,
            roles: { select: { role: true } },
          },
        },
      },
    });

    if (!record) return null;

    if (record.usedAt) {
      this.logger.warn(
        `Password reset token replayed for user ${record.userId}`,
      );
      return null;
    }

    if (record.expiresAt <= new Date()) return null;

    return record;
  }

  /** Best-effort security notice. Never blocks the change that triggered it. */
  private async notifyPasswordChanged(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, profile: { select: { displayName: true } } },
    });

    if (!user) return;

    this.dispatch(
      this.mail.send({
        to: user.email,
        toName: user.profile?.displayName ?? undefined,
        ...passwordChangedEmail({
          changedAt: new Date(),
          resetUrl: `${this.frontendUrl}/auth/forgot`,
          supportEmail: this.mail.supportEmail,
        }),
      }),
      'password changed notice',
    );
  }

  // --- Sign-in notices -----------------------------------------------------

  /**
   * Warn about a sign-in from a device we have not seen before.
   *
   * "Seen before" is answered from `RefreshToken`, which already records the
   * user agent and IP of every session — so this needs no device table and no
   * fingerprinting. It must be called *before* the new token is issued, or the
   * session being judged is already in the history it is compared against.
   *
   * A user's very first session is never announced: telling someone their brand
   * new account was signed in to, in the same breath as creating it, is noise.
   */
  async notifyIfNewDevice(
    userId: string,
    context: { userAgent?: string; ipAddress?: string },
  ): Promise<void> {
    const key = deviceKey(context.userAgent);

    const previous = await this.prisma.refreshToken.findMany({
      where: { userId },
      select: { userAgent: true },
      orderBy: { createdAt: 'desc' },
      // Enough to cover the devices anyone actually uses, without scanning the
      // whole history of a long-lived account on every sign-in.
      take: 50,
    });

    if (previous.length === 0) return;

    const seen = previous.some((token) => deviceKey(token.userAgent) === key);

    if (seen) return;

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });

    if (!user) return;

    this.accountMail.sendNewSignIn(
      user.email,
      describeDevice(context.userAgent),
      context.ipAddress,
      new Date(),
    );
  }

  // --- Email verification --------------------------------------------------

  /**
   * Issue and send a verification link. Safe to call on every signup: an
   * already-verified account is a no-op rather than a second email.
   */
  async sendVerificationEmail(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        emailVerifiedAt: true,
        profile: { select: { displayName: true } },
      },
    });

    if (!user || user.emailVerifiedAt) return;

    const token = this.generateToken();
    const expiresAt = new Date(
      Date.now() + this.verificationTtlMinutes * 60_000,
    );

    await this.prisma.$transaction([
      this.prisma.emailVerificationToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: new Date() },
      }),
      this.prisma.emailVerificationToken.create({
        data: {
          userId: user.id,
          email: user.email,
          tokenHash: this.hash(token),
          expiresAt,
        },
      }),
    ]);

    this.dispatch(
      this.mail.send({
        to: user.email,
        toName: user.profile?.displayName ?? undefined,
        ...emailVerificationEmail({
          verifyUrl: this.verifyUrl(token),
          expiresInMinutes: this.verificationTtlMinutes,
          supportEmail: this.mail.supportEmail,
        }),
      }),
      'email verification',
    );
  }

  /** Consume a verification link. Returns the address that was confirmed. */
  async verifyEmail(token: string): Promise<{ email: string }> {
    if (!token) {
      throw new BadRequestException('This verification link is invalid.');
    }

    const record = await this.prisma.emailVerificationToken.findUnique({
      where: { tokenHash: this.hash(token) },
      include: { user: { select: { id: true, email: true } } },
    });

    if (!record || record.usedAt || record.expiresAt <= new Date()) {
      throw new BadRequestException(
        'This verification link is invalid or has expired. Request a new one.',
      );
    }

    // The address on the account may have changed since the link was sent. A
    // stale token must not silently confirm an address nobody verified.
    if (!constantTimeEquals(record.email, record.user.email)) {
      throw new BadRequestException(
        'This link was sent to a different email address. Request a new one.',
      );
    }

    await this.prisma.$transaction([
      this.prisma.emailVerificationToken.update({
        where: { id: record.id },
        data: { usedAt: new Date() },
      }),
      this.prisma.user.update({
        where: { id: record.userId },
        data: { emailVerifiedAt: new Date() },
      }),
    ]);

    return { email: record.user.email };
  }

  /** Housekeeping for expired rows, mirroring TokenService.purgeExpired. */
  async purgeExpired(): Promise<number> {
    const now = new Date();

    const [resets, verifications] = await this.prisma.$transaction([
      this.prisma.passwordResetToken.deleteMany({
        where: { expiresAt: { lt: now } },
      }),
      this.prisma.emailVerificationToken.deleteMany({
        where: { expiresAt: { lt: now } },
      }),
    ]);

    return resets.count + verifications.count;
  }
}

/** Length-safe comparison for two addresses of possibly differing length. */
function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);

  if (left.length !== right.length) return false;

  return timingSafeEqual(left, right);
}

/** `a***@example.com` — identifies the inbox without exposing the address. */
function maskEmail(email: string): string {
  const [local, domain] = email.split('@');

  if (!domain) return '***';

  return `${local.slice(0, 1)}***@${domain}`;
}
