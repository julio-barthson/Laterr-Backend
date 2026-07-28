import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import type { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';

import type { EnvironmentVariables } from '../../config/env.validation';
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
  constructor(config: ConfigService<EnvironmentVariables, true>) {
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
   * Passport has already verified the signature and expiry. This only shapes
   * the payload into the object the rest of the app consumes — no database
   * read, which is what keeps authenticated requests to one round-trip.
   */
  validate(payload: AccessTokenPayload): AuthenticatedUser {
    if (!payload?.sub) {
      throw new UnauthorizedException('Malformed access token');
    }

    return {
      id: payload.sub,
      email: payload.email,
      roles: payload.roles ?? [],
    };
  }
}
