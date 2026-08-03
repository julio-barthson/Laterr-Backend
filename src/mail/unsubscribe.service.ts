import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';

import type { EnvironmentVariables } from '../config/env.validation';
import { PrismaService } from '../prisma/prisma.service';

/**
 * One-click unsubscribe for unprompted outreach.
 *
 * The link has to work with no session: someone who wants out of an email is
 * not going to sign in first, and requiring it is how "unsubscribe" becomes
 * "ignore and mark as spam" — which costs the sending domain far more than the
 * opt-out would have.
 *
 * The token is an HMAC over the user id rather than a stored row. There is
 * nothing to expire and nothing to clean up, it survives in an inbox
 * indefinitely, and it grants exactly one capability: setting a boolean that
 * reduces the mail this address receives. Worst case for a leaked token is that
 * someone silences their own notifications.
 */
@Injectable()
export class UnsubscribeService {
  private readonly logger = new Logger(UnsubscribeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  /**
   * Derived from the access secret rather than given its own variable. A
   * separate secret would be one more thing to configure and rotate for a token
   * whose worst outcome is a self-inflicted opt-out; the `unsubscribe:` prefix
   * keeps it from colliding with any other use of that key.
   */
  private get secret(): string {
    return `unsubscribe:${this.config.get('JWT_ACCESS_SECRET', { infer: true })}`;
  }

  private sign(userId: string): string {
    return createHmac('sha256', this.secret).update(userId).digest('base64url');
  }

  /** `<userId>.<signature>` — opaque to the recipient, verifiable by us. */
  token(userId: string): string {
    return `${userId}.${this.sign(userId)}`;
  }

  url(userId: string): string {
    const frontend = this.config
      .get('FRONTEND_URL', { infer: true })
      .replace(/\/$/, '');

    return `${frontend}/unsubscribe?token=${encodeURIComponent(this.token(userId))}`;
  }

  private verify(token: string): string | null {
    // A token is `uuid.signature`, and a uuid contains no dots — so splitting on
    // the last one is unambiguous even if the format ever grows.
    const separator = token.lastIndexOf('.');

    if (separator <= 0) return null;

    const userId = token.slice(0, separator);
    const presented = token.slice(separator + 1);
    const expected = this.sign(userId);

    const a = Buffer.from(presented);
    const b = Buffer.from(expected);

    if (a.length !== b.length) return null;

    return timingSafeEqual(a, b) ? userId : null;
  }

  /**
   * Honour an unsubscribe link.
   *
   * Reports success for any well-formed token whose user no longer exists, and
   * for one already opted out. The alternative leaks whether an address is
   * still registered to anyone holding an old email, and there is no useful
   * action either answer would enable.
   */
  async unsubscribe(token: string): Promise<{ ok: boolean }> {
    const userId = this.verify(token);

    if (!userId) return { ok: false };

    const { count } = await this.prisma.profile.updateMany({
      where: { id: userId },
      data: { outreachOptOut: true },
    });

    if (count > 0) {
      this.logger.log(`User ${userId} opted out of outreach email`);
    }

    return { ok: true };
  }

  /** Re-subscribing is only offered to a signed-in user, from settings. */
  async resubscribe(userId: string): Promise<void> {
    await this.prisma.profile.updateMany({
      where: { id: userId },
      data: { outreachOptOut: false },
    });
  }

  /** Whether unprompted outreach may be sent to this user. */
  async allowsOutreach(userId: string): Promise<boolean> {
    const profile = await this.prisma.profile.findUnique({
      where: { id: userId },
      select: { outreachOptOut: true },
    });

    // No profile is not a licence to mail someone. Fail closed.
    return profile ? !profile.outreachOptOut : false;
  }
}
