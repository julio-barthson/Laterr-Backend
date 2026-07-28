import type { AppRole } from '../generated/prisma/enums';

/** Claims carried in the access token. */
export interface AccessTokenPayload {
  /** User id. */
  sub: string;
  email: string;
  /** Platform roles, denormalised so RolesGuard needs no database round-trip. */
  roles: AppRole[];
}

/** Claims carried in the refresh token. */
export interface RefreshTokenPayload {
  sub: string;
  /** RefreshToken row id, so a presented token maps to a specific chain link. */
  jti: string;
}

/** What JwtStrategy attaches to the request, and @CurrentUser() returns. */
export interface AuthenticatedUser {
  id: string;
  email: string;
  roles: AppRole[];
}

export const ACCESS_TOKEN_COOKIE = 'laterr_access';
export const REFRESH_TOKEN_COOKIE = 'laterr_refresh';
