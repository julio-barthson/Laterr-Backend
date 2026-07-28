import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';

import type { AppRole } from '../../generated/prisma/enums';
import type { AuthenticatedUser } from '../auth.types';
import { ROLES_KEY } from '../decorators/roles.decorator';

/**
 * Replaces the SQL `has_role(auth.uid(), '<role>')` predicate.
 *
 * Roles are read from the access token rather than the database, so a role
 * revoked mid-session stays effective until the access token expires (15
 * minutes). That is the deliberate trade for not hitting Postgres on every
 * request. Anything needing instant revocation must re-check against the
 * database in the service.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<AppRole[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!required || required.length === 0) {
      return true;
    }

    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthenticatedUser }>();

    const user = request.user;

    if (!user) {
      // JwtAuthGuard runs first, so this means the route is @Public but also
      // role-gated — a contradiction worth failing loudly rather than allowing.
      throw new ForbiddenException('Insufficient role');
    }

    if (!required.some((role) => user.roles.includes(role))) {
      throw new ForbiddenException('Insufficient role');
    }

    return true;
  }
}
