import { NotFoundException } from '@nestjs/common';

/**
 * Ownership-scoped mutation helpers.
 *
 * In the Lovable build, 89 of 131 table accesses carried no ownership filter —
 * `updateScheduleStatus` and `deleteSchedule`, for instance, matched on `id`
 * alone. Row Level Security made that safe. Nothing does anymore.
 *
 * The rule these helpers enforce: never `update({ where: { id } })` or
 * `delete({ where: { id } })` on a user-owned row. Always `updateMany` /
 * `deleteMany` with the owner column in the filter, then treat a zero count as
 * "not found". Prisma's `update` only accepts unique fields in `where`, so it
 * physically cannot take a composite `{ id, ownerId }` filter — which is what
 * makes the unsafe form so easy to reach for.
 *
 * Returning 404 rather than 403 for someone else's row is deliberate: a 403
 * confirms the row exists.
 */

export interface AffectedCount {
  count: number;
}

/**
 * Run a scoped updateMany/deleteMany and fail if it matched nothing.
 *
 *   await mutateOwned(
 *     () => prisma.schedule.updateMany({
 *       where: { id, userId: actorId },
 *       data: { status },
 *     }),
 *     'Schedule',
 *   )
 */
export async function mutateOwned(
  operation: () => Promise<AffectedCount>,
  resource: string,
): Promise<void> {
  const { count } = await operation();

  if (count === 0) {
    throw new NotFoundException(`${resource} not found`);
  }
}

/** Throw 404 when a scoped read came back empty. */
export function requireFound<T>(
  row: T | null | undefined,
  resource: string,
): T {
  if (row === null || row === undefined) {
    throw new NotFoundException(`${resource} not found`);
  }

  return row;
}
