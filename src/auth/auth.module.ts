import { Logger, Module, type Provider } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';

import {
  isGoogleOAuthConfigured,
  type EnvironmentVariables,
} from '../config/env.validation';
import { MailModule } from '../mail/mail.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { CredentialsService } from './credentials.service';
import { GoogleOAuthGuard } from './guards/google-oauth.guard';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { WorkspaceGuard } from './guards/workspace.guard';
import { GoogleStrategy } from './strategies/google.strategy';
import { JwtStrategy } from './strategies/jwt.strategy';
import { TokenService } from './token.service';

/**
 * GoogleStrategy is only instantiated when all three GOOGLE_* variables are
 * present. Registering it unconditionally would crash the app at boot with
 * "OAuth2Strategy requires a clientID option" — which would make Google
 * credentials mandatory for local development.
 */
const googleStrategyProvider: Provider = {
  provide: GoogleStrategy,
  inject: [ConfigService],
  useFactory: (config: ConfigService<EnvironmentVariables, true>) => {
    const configured = isGoogleOAuthConfigured({
      GOOGLE_CLIENT_ID: config.get('GOOGLE_CLIENT_ID', { infer: true }),
      GOOGLE_CLIENT_SECRET: config.get('GOOGLE_CLIENT_SECRET', { infer: true }),
      GOOGLE_CALLBACK_URL: config.get('GOOGLE_CALLBACK_URL', { infer: true }),
    });

    if (!configured) {
      Logger.warn(
        'Google OAuth is not configured — /auth/google will return 401. ' +
          'Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_CALLBACK_URL to enable it.',
        'AuthModule',
      );

      return null;
    }

    return new GoogleStrategy(config);
  },
};

@Module({
  imports: [
    ConfigModule,
    MailModule,
    PassportModule.register({ defaultStrategy: 'jwt', session: false }),
    // Secrets are passed per-signing-call in TokenService, since access and
    // refresh tokens use different ones.
    JwtModule.register({}),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    TokenService,
    CredentialsService,
    JwtStrategy,
    googleStrategyProvider,
    GoogleOAuthGuard,
    WorkspaceGuard,
    // Deny by default: every route requires authentication unless marked
    // @Public(). RolesGuard is a no-op without @Roles(), so it is safe to run
    // globally too.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [AuthService, TokenService, CredentialsService, WorkspaceGuard],
})
export class AuthModule {}
