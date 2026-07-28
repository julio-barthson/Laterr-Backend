import {
  Injectable,
  ServiceUnavailableException,
  type ExecutionContext,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthGuard } from '@nestjs/passport';

import {
  isGoogleOAuthConfigured,
  type EnvironmentVariables,
} from '../../config/env.validation';

/**
 * Wraps the Google passport guard so an unconfigured deployment answers with a
 * clean 503 instead of a 500.
 *
 * Without this, Passport throws "Unknown authentication strategy" deep in the
 * request pipeline, which surfaces as an internal server error — indis-
 * tinguishable from a real crash, and misleading to anyone debugging.
 */
@Injectable()
export class GoogleOAuthGuard extends AuthGuard('google') {
  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {
    super();
  }

  override canActivate(context: ExecutionContext) {
    const configured = isGoogleOAuthConfigured({
      GOOGLE_CLIENT_ID: this.config.get('GOOGLE_CLIENT_ID', { infer: true }),
      GOOGLE_CLIENT_SECRET: this.config.get('GOOGLE_CLIENT_SECRET', {
        infer: true,
      }),
      GOOGLE_CALLBACK_URL: this.config.get('GOOGLE_CALLBACK_URL', {
        infer: true,
      }),
    });

    if (!configured) {
      throw new ServiceUnavailableException(
        'Google sign-in is not configured on this server',
      );
    }

    return super.canActivate(context);
  }
}
