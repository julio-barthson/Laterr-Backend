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

  list(actorId: string, filter: ListSchedulesFilter = {}) {
    return this.prisma.schedule.findMany({
      where: {
        userId: actorId,
        category: filter.category,
        status: filter.status,
      },
      orderBy: { startsAt: 'asc' },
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
  search(actorId: string, query: string, limit: number) {
    return this.prisma.schedule.findMany({
      where: {
        userId: actorId,
        OR: [
          { title: { contains: query, mode: 'insensitive' } },
          { description: { contains: query, mode: 'insensitive' } },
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
      },
    });
  }

  async findOne(actorId: string, id: string) {
    const schedule = await this.prisma.schedule.findFirst({
      where: { id, userId: actorId },
      include: { followups: { orderBy: { createdAt: 'desc' } } },
    });

    return requireFound(schedule, 'Schedule');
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
