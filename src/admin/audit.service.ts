import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client';

import { PrismaService } from '../prisma/prisma.service';

/**
 * Append-only record of privileged actions.
 *
 * `owner_audit_log` had no INSERT policy for any role in the original — rows
 * arrived through the service key only. The equivalent here is that nothing
 * outside this service writes the table, and there is no update or delete
 * method at all.
 *
 * A failed write is logged rather than thrown: losing an audit row is bad, but
 * failing the action the operator just took because its receipt could not be
 * filed is worse, and would leave the two out of sync in the other direction.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(
    actorId: string,
    action: string,
    targetUserId: string | null = null,
    metadata: Prisma.InputJsonValue = {},
  ): Promise<void> {
    try {
      await this.prisma.ownerAuditLog.create({
        data: { actorId, action, targetUserId, metadata },
      });
    } catch (error) {
      this.logger.error(
        `Failed to record audit entry ${action} by ${actorId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  list(limit = 200) {
    return this.prisma.ownerAuditLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }
}
