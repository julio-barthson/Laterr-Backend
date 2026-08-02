import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import type { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';

import type { EnvironmentVariables } from '../../config/env.validation';
import { PrismaService } from '../../prisma/prisma.service';
import {
  ACCESS_TOKEN_COOKIE,
  type AccessTokenPayload,
  type AuthenticatedUser,
} from '../auth.types';

/**
 * Reads the access token from an httpOnly cookie, with an Authorization header
 * fallback so non-browser clients and tests can authenticate too.
 */
function extractFromCookie(request: Request): string | null {
  const cookies = request.cookies as Record<string, string> | undefined;

  return cookies?.[ACCESS_TOKEN_COOKIE] ?? null;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    config: ConfigService<EnvironmentVariables, true>,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        extractFromCookie,
        ExtractJwt.fromAuthHeaderAsBearerToken(),
      ]),
      ignoreExpiration: false,
      secretOrKey: config.get('JWT_ACCESS_SECRET', { infer: true }),
    });
  }

  /**
   * Passport has already verified the signature and expiry. What remains is the
   * one thing a signature cannot express: whether the session was killed after
   * the token was minted.
   *
   * This costs one indexed primary-key lookup per authenticated request, which
   * is a deliberate trade. Without it, revoking refresh tokens on a password
   * change does not end the session — the access token is stateless and stays
   * valid until its own `exp`, leaving whoever prompted the reset signed in for
   * up to JWT_ACCESS_TTL. For a password reset, that is the whole point of the
   * exercise, so the round-trip is worth paying on every request.
   */
  async validate(payload: AccessTokenPayload): Promise<AuthenticatedUser> {
    if (!payload?.sub) {
      throw new UnauthorizedException('Malformed access token');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { sessionsValidFrom: true },
    });

    // Deleted mid-session. The token is still perfectly valid on its face,
    // which is exactly why this has to be checked here.
    if (!user) {
      throw new UnauthorizedException('Account no longer exists');
    }

    if (isIssuedBefore(payload, user.sessionsValidFrom)) {
      throw new UnauthorizedException('Session ended — sign in again');
    }

    return {
      id: payload.sub,
      email: payload.email,
      roles: payload.roles ?? [],
    };
  }
}

/**
 * Whether a token predates the account's session cut-off.
 *
 * `iat` is whole seconds, so it is compared against the cut-off floored to the
 * same resolution. Without the floor, a token minted in the same second as the
 * cut-off — which is precisely what happens when a password change issues a
 * replacement session — would look older than it and be rejected immediately,
 * signing the user out of the change they just made.
 */
function isIssuedBefore(
  payload: AccessTokenPayload & { iat?: number },
  cutoff: Date | null,
): boolean {
  if (!cutoff) return false;
  if (typeof payload.iat !== 'number') {
    // A token with no `iat` cannot be proven to postdate the cut-off, and a
    // cut-off exists precisely because something went wrong. Fail closed.
    return true;
  }

  return payload.iat < Math.floor(cutoff.getTime() / 1000);
}
