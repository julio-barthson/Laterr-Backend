import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import {
  Strategy,
  type Profile,
  type VerifyCallback,
} from 'passport-google-oauth20';

import type { EnvironmentVariables } from '../../config/env.validation';

export interface GoogleIdentity {
  googleId: string;
  email: string;
  displayName?: string;
  avatarUrl?: string;
  emailVerified: boolean;
}

/**
 * Only registered when all three GOOGLE_* variables are set — see AuthModule.
 * Local development therefore needs no Google credentials.
 */
@Injectable()
export class GoogleStrategy extends PassportStrategy(Strategy, 'google') {
  constructor(config: ConfigService<EnvironmentVariables, true>) {
    super({
      clientID: config.get('GOOGLE_CLIENT_ID', { infer: true }),
      clientSecret: config.get('GOOGLE_CLIENT_SECRET', { infer: true }),
      callbackURL: config.get('GOOGLE_CALLBACK_URL', { infer: true })!,
      scope: ['email', 'profile'],
    });
  }

  validate(
    _accessToken: string,
    _refreshToken: string,
    profile: Profile,
    done: VerifyCallback,
  ): void {
    const email = profile.emails?.[0];

    if (!email?.value) {
      done(new Error('Google account has no email address'), false);
      return;
    }

    const identity: GoogleIdentity = {
      googleId: profile.id,
      email: email.value.toLowerCase(),
      displayName: profile.displayName,
      avatarUrl: profile.photos?.[0]?.value,
      // passport-google-oauth20 types this loosely; Google returns a boolean.
      emailVerified: (email as { verified?: boolean }).verified === true,
    };

    done(null, identity);
  }
}
