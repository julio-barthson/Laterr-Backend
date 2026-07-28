import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomUUID } from 'node:crypto';

import type { EnvironmentVariables } from '../config/env.validation';
import type { AppRole } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import type { AccessTokenPayload, RefreshTokenPayload } from './auth.types';

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  refreshTokenId: string;
  refreshExpiresAt: Date;
}

export interface TokenContext {
  userAgent?: string;
  ipAddress?: string;
}

interface TokenSubject {
  id: string;
  email: string;
  roles: AppRole[];
}

@Injectable()
export class TokenService {
  private readonly logger = new Logger(TokenService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  /**
   * SHA-256, not argon2: the token is a signed JWT carrying a random uuid, so
   * it already has far more entropy than a password and needs no key
   * stretching — only to be unreadable if the table is exfiltrated.
   */
  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private get refreshTtlDays(): number {
    return this.config.get('JWT_REFRESH_TTL_DAYS', { infer: true });
  }

  private get refreshSecret(): string {
    return this.config.get('JWT_REFRESH_SECRET', { infer: true });
  }

  async issue(
    user: TokenSubject,
    context: TokenContext = {},
  ): Promise<IssuedTokens> {
    const jti = randomUUID();
    const expiresAt = new Date(
      Date.now() + this.refreshTtlDays * 24 * 60 * 60 * 1000,
    );

    const accessPayload: AccessTokenPayload = {
      sub: user.id,
      email: user.email,
      roles: user.roles,
    };

    const accessToken = await this.jwt.signAsync(accessPayload, {
      secret: this.config.get('JWT_ACCESS_SECRET', { infer: true }),
      expiresIn: this.config.get('JWT_ACCESS_TTL', { infer: true }),
    });

    const refreshPayload: RefreshTokenPayload = { sub: user.id, jti };

    const refreshToken = await this.jwt.signAsync(refreshPayload, {
      secret: this.refreshSecret,
      expiresIn: `${this.refreshTtlDays}d`,
    });

    // A valid signature is necessary but not sufficient — the row must also
    // exist and be live. That is what makes server-side revocation work at all.
    await this.prisma.refreshToken.create({
      data: {
        id: jti,
        userId: user.id,
        tokenHash: this.hash(refreshToken),
        expiresAt,
        userAgent: context.userAgent,
        ipAddress: context.ipAddress,
      },
    });

    return {
      accessToken,
      refreshToken,
      refreshTokenId: jti,
      refreshExpiresAt: expiresAt,
    };
  }

  /**
   * Verify a presented refresh token and rotate it.
   *
   * Reuse detection: a token that has already been rotated carries
   * `replacedById`. Seeing it again means either the legitimate holder replayed
   * a stale token or an attacker is using a stolen copy. The two are
   * indistinguishable from here, so the safe response is to revoke the whole
   * chain and force re-authentication.
   */
  async rotate(
    presented: string,
    context: TokenContext = {},
  ): Promise<IssuedTokens> {
    let payload: RefreshTokenPayload;

    try {
      payload = await this.jwt.verifyAsync<RefreshTokenPayload>(presented, {
        secret: this.refreshSecret,
      });
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const stored = await this.prisma.refreshToken.findUnique({
      where: { id: payload.jti },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            roles: { select: { role: true } },
          },
        },
      },
    });

    if (!stored || stored.tokenHash !== this.hash(presented)) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (stored.replacedById || stored.revokedAt) {
      this.logger.warn(
        `Refresh token reuse detected for user ${stored.userId}; revoking all sessions`,
      );

      await this.revokeAllForUser(stored.userId);

      throw new UnauthorizedException('Refresh token already used');
    }

    if (stored.expiresAt <= new Date()) {
      throw new UnauthorizedException('Refresh token expired');
    }

    const issued = await this.issue(
      {
        id: stored.user.id,
        email: stored.user.email,
        roles: stored.user.roles.map((r) => r.role),
      },
      context,
    );

    await this.prisma.refreshToken.update({
      where: { id: stored.id },
      data: { revokedAt: new Date(), replacedById: issued.refreshTokenId },
    });

    return issued;
  }

  /** Revoke a single session — logout on this device. */
  async revoke(presented: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash: this.hash(presented), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Revoke every session for a user — password change, or reuse detected. */
  async revokeAllForUser(userId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Housekeeping for expired rows. Safe to call from a scheduled job. */
  async purgeExpired(): Promise<number> {
    const { count } = await this.prisma.refreshToken.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });

    return count;
  }
}
