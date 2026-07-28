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

  /**
   * Attributes every auth cookie is set *and* cleared with.
   *
   * `sameSite` has to differ by environment. In development the API and the app
   * are both on `localhost`, which the browser treats as the same site, so `lax`
   * works and `none` would not — `none` requires `Secure`, and there is no TLS
   * on localhost.
   *
   * In production they are separate origins (Vercel and wherever the API runs),
   * making every API call cross-site. A `lax` cookie is silently dropped by the
   * browser on a cross-site fetch: login returns 200 with a user body, no cookie
   * is stored, and the next guarded page bounces back to /auth. `none` is what
   * permits it, and it is strictly more permissive than `lax`, so the Google
   * OAuth redirect the old comment worried about still works.
   */
  private cookieOptions(expires: Date): CookieOptions {
    return { ...this.baseCookieOptions(), expires };
  }

  private baseCookieOptions(): CookieOptions {
    const crossSite = this.isProduction;

    return {
      httpOnly: true,
      sameSite: crossSite ? 'none' : 'lax',
      // Not merely tied to production by coincidence: SameSite=None is rejected
      // by browsers unless the cookie is also Secure.
      secure: crossSite,
      path: '/',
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
    // Must match how they were set, attribute for attribute — a browser will
    // not clear a SameSite=None cookie with a Lax clear.
    const options = this.baseCookieOptions();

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
