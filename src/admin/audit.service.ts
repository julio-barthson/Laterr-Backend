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

  /**
   * Recent entries, with the people named.
   *
   * The table stores bare user ids, which makes the log almost unreadable —
   * "who granted this role" is the first question anyone asks it, and a
   * truncated UUID does not answer it. Identities are resolved in one extra
   * query rather than a join per row, and a null actor/target simply means the
   * account has since been deleted.
   */
  async list(limit = 200) {
    const entries = await this.prisma.ownerAuditLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    if (entries.length === 0) return [];

    const ids = [
      ...new Set(
        entries.flatMap((entry) =>
          [entry.actorId, entry.targetUserId].filter(
            (id): id is string => id !== null,
          ),
        ),
      ),
    ];

    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        email: true,
        profile: { select: { displayName: true, username: true } },
      },
    });

    const byId = new Map(users.map((user) => [user.id, user]));

    const describe = (id: string | null) => {
      if (!id) return null;

      const user = byId.get(id);

      if (!user) return null;

      return {
        id,
        email: user.email,
        displayName: user.profile?.displayName ?? null,
        username: user.profile?.username ?? null,
      };
    };

    return entries.map((entry) => ({
      ...entry,
      actor: describe(entry.actorId),
      target: describe(entry.targetUserId),
    }));
  }
}
