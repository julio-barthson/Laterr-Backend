import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { CookieOptions, Request, Response } from 'express';

import { NodeEnv, type EnvironmentVariables } from '../config/env.validation';
import { AuthService } from './auth.service';
import {
  ACCESS_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE,
  type AuthenticatedUser,
} from './auth.types';
import { CurrentUser } from './decorators/current-user.decorator';
import { GoogleOAuthGuard } from './guards/google-oauth.guard';
import { Public } from './decorators/public.decorator';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import type { GoogleIdentity } from './strategies/google.strategy';
import { TokenService, type IssuedTokens } from './token.service';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  private get isProduction(): boolean {
    return this.config.get('NODE_ENV', { infer: true }) === NodeEnv.Production;
  }

  private cookieOptions(expires: Date): CookieOptions {
    return {
      httpOnly: true,
      // Lax rather than Strict: Strict would drop the cookie on the redirect
      // back from Google, breaking OAuth sign-in.
      sameSite: 'lax',
      secure: this.isProduction,
      path: '/',
      expires,
    };
  }

  private setAuthCookies(response: Response, issued: IssuedTokens): void {
    // The access cookie's lifetime intentionally matches the refresh token's.
    // The JWT's own `exp` is what actually expires the access token; a short
    // cookie lifetime would only mean the browser silently discards it and the
    // client cannot tell an expired session from a missing one.
    response.cookie(
      ACCESS_TOKEN_COOKIE,
      issued.accessToken,
      this.cookieOptions(issued.refreshExpiresAt),
    );

    response.cookie(
      REFRESH_TOKEN_COOKIE,
      issued.refreshToken,
      this.cookieOptions(issued.refreshExpiresAt),
    );
  }

  private clearAuthCookies(response: Response): void {
    const options: CookieOptions = {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.isProduction,
      path: '/',
    };

    response.clearCookie(ACCESS_TOKEN_COOKIE, options);
    response.clearCookie(REFRESH_TOKEN_COOKIE, options);
  }

  private contextOf(request: Request) {
    return {
      userAgent: request.get('user-agent') ?? undefined,
      ipAddress: request.ip,
    };
  }

  @Public()
  @Post('register')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async register(
    @Body() dto: RegisterDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const user = await this.auth.register(dto);
    const issued = await this.tokens.issue(user, this.contextOf(request));

    this.setAuthCookies(response, issued);

    return { user };
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async login(
    @Body() dto: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const user = await this.auth.validateCredentials(dto.email, dto.password);
    const issued = await this.tokens.issue(user, this.contextOf(request));

    this.setAuthCookies(response, issued);

    return { user };
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const cookies = request.cookies as Record<string, string> | undefined;
    const presented = cookies?.[REFRESH_TOKEN_COOKIE];

    if (!presented) {
      throw new UnauthorizedException('No refresh token');
    }

    try {
      const issued = await this.tokens.rotate(
        presented,
        this.contextOf(request),
      );
      this.setAuthCookies(response, issued);

      return { ok: true };
    } catch (error) {
      // A failed refresh means the session is unusable. Clear the cookies so
      // the browser stops replaying a token that will never work again.
      this.clearAuthCookies(response);
      throw error;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    const cookies = request.cookies as Record<string, string> | undefined;
    const presented = cookies?.[REFRESH_TOKEN_COOKIE];

    if (presented) {
      await this.tokens.revoke(presented);
    }

    this.clearAuthCookies(response);
  }

  /** Roles come from the database here, not the token, so this reflects
   * revocations that happened mid-session. */
  @Get('me')
  async me(@CurrentUser() user: AuthenticatedUser) {
    const roles = await this.auth.currentRoles(user.id);

    return { user: { ...user, roles } };
  }

  // --- Google OAuth --------------------------------------------------------
  // Both routes answer 503 when Google is not configured — see
  // GoogleOAuthGuard. Passport handles the redirect; there is no body here.

  @Public()
  @Get('google')
  @UseGuards(GoogleOAuthGuard)
  googleStart(): void {
    // Intentionally empty — the guard issues the redirect to Google.
  }

  @Public()
  @Get('google/callback')
  @UseGuards(GoogleOAuthGuard)
  async googleCallback(
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const identity = request.user as GoogleIdentity | undefined;

    if (!identity) {
      throw new BadRequestException('Google authentication failed');
    }

    const user = await this.auth.findOrCreateGoogleUser(identity);
    const issued = await this.tokens.issue(user, this.contextOf(request));

    this.setAuthCookies(response, issued);

    // Hand control back to the SPA rather than returning JSON — this endpoint
    // is reached by a browser redirect, not by fetch().
    const frontend = this.config.get('FRONTEND_URL', { infer: true });
    response.redirect(`${frontend}/auth/callback`);
  }
}
