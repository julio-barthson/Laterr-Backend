import { ForbiddenException, Injectable } from '@nestjs/common';

import { AppRole } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Re-checks a platform role against the database.
 *
 * RolesGuard reads roles from the access token, which leaves up to 15 minutes
 * between a revocation and its effect. That trade is fine for ordinary routes
 * and not fine for the admin and owner consoles, so those gate twice: the
 * cheap token check on the controller, then this on every privileged call.
 *
 * It is also what the original did — `assertAdmin` / `assertOwner` both hit
 * `user_roles` on each request.
 */
@Injectable()
export class PlatformRoleService {
  constructor(private readonly prisma: PrismaService) {}

  async has(userId: string, role: AppRole): Promise<boolean> {
    const row = await this.prisma.userRole.findUnique({
      where: { userId_role: { userId, role } },
      select: { role: true },
    });

    return row !== null;
  }

  async assertAdmin(userId: string): Promise<void> {
    if (!(await this.has(userId, AppRole.admin))) {
      throw new ForbiddenException('Admin access required');
    }
  }

  async assertOwner(userId: string): Promise<void> {
    if (!(await this.has(userId, AppRole.owner))) {
      throw new ForbiddenException('Owner access required');
    }
  }
}
