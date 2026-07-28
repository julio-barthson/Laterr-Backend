import { SetMetadata } from '@nestjs/common';

import type { AppRole } from '../../generated/prisma/enums';

export const ROLES_KEY = 'roles';

/**
 * Require at least one of the listed platform roles. Replaces the SQL
 * `has_role(auth.uid(), '<role>')` predicate.
 *
 * Note `owner` is not implicitly a superset of `admin` — the original granted
 * both rows explicitly to the platform owner, so a route needing either must
 * list both.
 */
export const Roles = (...roles: AppRole[]) => SetMetadata(ROLES_KEY, roles);
