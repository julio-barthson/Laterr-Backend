import { BadRequestException, Injectable } from '@nestjs/common';

import { mutateOwned, requireFound } from '../common/ownership';
import { PrismaService } from '../prisma/prisma.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import type {
  ScheduleCategory,
  ScheduleStatus,
} from '../generated/prisma/enums';
import type { CreateScheduleDto } from './dto/schedule.dto';
import type { UpdateScheduleDto } from './dto/update-schedule.dto';

export interface ListSchedulesFilter {
  category?: ScheduleCategory;
  status?: ScheduleStatus;
}

/**
 * What a caller is allowed to *see*.
 *
 * Their own rows, plus anything opted in to a workspace they belong to. Built
 * in one place and reused by every read, because the rule is now two clauses
 * instead of one and a read that remembers only the first would show a
 * teammate's private schedules to nobody — while a read that remembers only the
 * second would show them to everybody. There is no database-side backstop; this
 * function is the boundary.
 *
 * Deliberately *not* used by any write. Sharing grants reading, never editing:
 * update, status and delete all keep the bare `userId` filter, so the safe
 * default survives anyone extending this file later.
 */
export type ScheduleVisibility =
  | { userId: string }
  | { OR: [{ userId: string }, { workspaceId: { in: string[] } }] };

/**
 * Every method here takes the acting user as its first argument and scopes on
 * it. In the Lovable build, `listSchedules`, `getSchedule`,
 * `updateScheduleStatus` and `deleteSchedule` all matched on id alone — Row
 * Level Security was the only thing preventing one user from reading or
 * deleting another's rows. There is no such backstop now.
 */
@Injectable()
export class SchedulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptions: SubscriptionsService,
  ) {}

  /**
   * Rows the caller may read: their own, plus whatever has been shared into a
   * workspace they are a member of.
   *
   * The membership lookup is a second query rather than a nested relation
   * filter so the resulting `where` stays a plain id list — Prisma can use
   * `schedules_workspace_starts_idx` for that, where a correlated subquery on
   * `workspace.members.some` would scan.
   *
   * Someone in no workspace at all gets the single-clause form, which is both
   * faster and exactly what every account had before sharing existed.
   */
  private async visibleTo(actorId: string): Promise<ScheduleVisibility> {
    const memberships = await this.prisma.workspaceMember.findMany({
      where: { userId: actorId },
      select: { workspaceId: true },
    });

    if (memberships.length === 0) return { userId: actorId };

    return {
      OR: [
        { userId: actorId },
        { workspaceId: { in: memberships.map((m) => m.workspaceId) } },
      ],
    };
  }

  /**
   * Who owns each row, so a shared one can be labelled.
   *
   * A list mixing your schedules with a teammate's is unreadable without it —
   * and worse, actively misleading, because every row otherwise looks like
   * yours. Only the display fields: this is rendered to everyone in the
   * workspace, so it is not the place to leak an email address.
   */
  private static readonly OWNER_SELECT = {
    select: {
      id: true,
      profile: {
        select: { displayName: true, username: true, avatarUrl: true },
      },
    },
  } as const;

  async list(actorId: string, filter: ListSchedulesFilter = {}) {
    return this.prisma.schedule.findMany({
      where: {
        ...(await this.visibleTo(actorId)),
        category: filter.category,
        status: filter.status,
      },
      orderBy: { startsAt: 'asc' },
      include: { user: SchedulesService.OWNER_SELECT },
    });
  }

  /**
   * Keyword search across title and description, scoped to the caller.
   *
   * Added for the `search_schedules` AI tool. `contains` with `mode:
   * 'insensitive'` rather than string interpolation into a raw `ilike`: the
   * original built `title.ilike.%${query}%` by hand, so a query containing a
   * comma or a parenthesis broke out of the filter expression.
   */
  async search(actorId: string, query: string, limit: number) {
    return this.prisma.schedule.findMany({
      where: {
        // AND, because the visibility rule is itself an OR. Spreading it
        // alongside the keyword OR would leave one `OR` key overwriting the
        // other, and whichever lost would stop constraining anything.
        AND: [
          await this.visibleTo(actorId),
          {
            OR: [
              { title: { contains: query, mode: 'insensitive' } },
              { description: { contains: query, mode: 'insensitive' } },
            ],
          },
        ],
      },
      orderBy: { startsAt: 'desc' },
      take: limit,
      select: {
        id: true,
        title: true,
        category: true,
        status: true,
        startsAt: true,
        // Both carried so a caller — the AI tool especially — can tell its own
        // rows from a teammate's. Without them a shared schedule is
        // indistinguishable from an owned one, and the model would offer to
        // edit something it will be refused.
        userId: true,
        workspaceId: true,
      },
    });
  }

  /**
   * One schedule, if the caller may see it.
   *
   * Follow-ups are included only for the owner. They are the AI's private
   * check-in with the person whose schedule it is — "how did the appointment
   * go?" and the reply — and sharing an *event* is not consent to share the
   * conversation about it. They are separately `userId`-scoped everywhere else,
   * so reading them through the schedule relation is the one path that would
   * have bypassed that.
   */
  async findOne(actorId: string, id: string) {
    const schedule = await this.prisma.schedule.findFirst({
      where: { AND: [{ id }, await this.visibleTo(actorId)] },
      include: {
        user: SchedulesService.OWNER_SELECT,
        followups: { orderBy: { createdAt: 'desc' } },
      },
    });

    const found = requireFound(schedule, 'Schedule');

    if (found.userId !== actorId) {
      return { ...found, followups: [] };
    }

    return found;
  }

  async create(actorId: string, dto: CreateScheduleDto) {
    // Freemium gate. Throws 403 with error code FREEMIUM_LIMIT so the client
    // can tell a paywall from an ordinary permission failure.
    await this.subscriptions.assertCanCreateSchedule(actorId);

    const { startsAt: startsAtRaw, endsAt: endsAtRaw, ...scalars } = dto;

    const startsAt = this.parseDate(startsAtRaw, 'startsAt');
    const endsAt = endsAtRaw ? this.parseDate(endsAtRaw, 'endsAt') : null;

    this.assertWindow(startsAt, endsAt);

    return this.prisma.schedule.create({
      data: { ...scalars, userId: actorId, startsAt, endsAt },
    });
  }

  async update(actorId: string, id: string, dto: UpdateScheduleDto) {
    const { startsAt: startsAtRaw, endsAt: endsAtRaw, ...scalars } = dto;

    const startsAt = startsAtRaw
      ? this.parseDate(startsAtRaw, 'startsAt')
      : undefined;

    // Distinguish "not supplied" from "explicitly cleared": endsAt is nullable,
    // so `undefined` must leave it alone while `null` must blank it.
    const endsAt =
      endsAtRaw === undefined
        ? undefined
        : endsAtRaw
          ? this.parseDate(endsAtRaw, 'endsAt')
          : null;

    // A partial update can change one end of the window, so the pair has to be
    // validated against the stored row rather than against the payload alone.
    if (startsAt !== undefined || endsAt !== undefined) {
      const current = await this.prisma.schedule.findFirst({
        where: { id, userId: actorId },
        select: { startsAt: true, endsAt: true },
      });

      const existing = requireFound(current, 'Schedule');

      this.assertWindow(
        startsAt ?? existing.startsAt,
        endsAt === undefined ? existing.endsAt : endsAt,
      );
    }

    await mutateOwned(
      () =>
        this.prisma.schedule.updateMany({
          where: { id, userId: actorId },
          data: {
            ...scalars,
            ...(startsAt !== undefined ? { startsAt } : {}),
            ...(endsAt !== undefined ? { endsAt } : {}),
          },
        }),
      'Schedule',
    );

    return this.findOne(actorId, id);
  }

  async setStatus(actorId: string, id: string, status: ScheduleStatus) {
    await mutateOwned(
      () =>
        this.prisma.schedule.updateMany({
          where: { id, userId: actorId },
          data: { status },
        }),
      'Schedule',
    );

    return this.findOne(actorId, id);
  }

  /**
   * Share one schedule into a workspace, or take it back.
   *
   * Its own endpoint rather than a field on the general update, so the sharing
   * decision cannot ride along inside an unrelated edit — and so the membership
   * check below is unmissable.
   *
   * Two things are verified, and both matter:
   *
   *   1. The caller owns the schedule. Sharing is a write, and a member who can
   *      read a shared row must not be able to re-share it somewhere else.
   *   2. The caller belongs to the target workspace. Without this, anyone could
   *      push a row into any workspace whose id they could guess and have it
   *      appear in strangers' lists — publishing to an audience rather than
   *      leaking from one, which no read-side check would catch.
   */
  async setWorkspace(
    actorId: string,
    id: string,
    workspaceId: string | null,
  ): Promise<{ id: string; workspaceId: string | null }> {
    if (workspaceId !== null) {
      const membership = await this.prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId: actorId } },
        select: { id: true },
      });

      // 404, not 403: a 403 would confirm the workspace exists to someone
      // probing ids.
      requireFound(membership, 'Workspace');
    }

    await mutateOwned(
      () =>
        this.prisma.schedule.updateMany({
          where: { id, userId: actorId },
          data: { workspaceId },
        }),
      'Schedule',
    );

    return { id, workspaceId };
  }

  async remove(actorId: string, id: string) {
    await mutateOwned(
      () => this.prisma.schedule.deleteMany({ where: { id, userId: actorId } }),
      'Schedule',
    );
  }

  private parseDate(raw: string, field: string): Date {
    const parsed = new Date(raw);

    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${field} is not a valid date`);
    }

    return parsed;
  }

  /**
   * Unlike `bookings`, the `schedules` table carries no CHECK on the time
   * window — `endsAt` is nullable and open-ended entries are legitimate. So
   * ordering is enforced here or not at all.
   */
  private assertWindow(startsAt: Date, endsAt: Date | null): void {
    if (endsAt && endsAt <= startsAt) {
      throw new BadRequestException('endsAt must be after startsAt');
    }
  }
}
