import { BadRequestException, Injectable } from '@nestjs/common';

import { mutateOwned } from '../common/ownership';
import { PrismaService } from '../prisma/prisma.service';
import type {
  AvailabilityRuleDto,
  SaveAvailabilityDto,
  UpsertDateOverrideDto,
} from './dto/availability.dto';

/** Monday–Friday, 09:00–17:00. The original's seed for a new schedule. */
const DEFAULT_RULES: AvailabilityRuleDto[] = [1, 2, 3, 4, 5].map((weekday) => ({
  weekday,
  startMin: 9 * 60,
  endMin: 17 * 60,
}));

@Injectable()
export class AvailabilityService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The caller's availability, creating the default schedule on first access.
   *
   * The original seeded the timezone from
   * `Intl.DateTimeFormat().resolvedOptions().timeZone` — but that ran inside a
   * server function, so it resolved to the *server's* zone and every user got
   * whatever the host was set to. Using the user's own profile timezone is
   * plainly what was meant; UTC is the fallback.
   */
  async findOwn(actorId: string) {
    const existing = await this.prisma.availabilitySchedule.findFirst({
      where: { ownerId: actorId, isDefault: true },
      include: {
        rules: { orderBy: [{ weekday: 'asc' }, { startMin: 'asc' }] },
      },
    });

    const schedule = existing ?? (await this.createDefault(actorId));

    const overrides = await this.prisma.dateOverride.findMany({
      where: { ownerId: actorId },
      orderBy: { theDate: 'asc' },
    });

    return { schedule, rules: schedule.rules, overrides };
  }

  /** Replaces the timezone and the entire rule set in one transaction. */
  async save(actorId: string, dto: SaveAvailabilityDto) {
    this.assertRulesCoherent(dto.rules);

    const existing = await this.prisma.availabilitySchedule.findFirst({
      where: { ownerId: actorId, isDefault: true },
      select: { id: true },
    });

    const scheduleId = existing?.id ?? (await this.createDefault(actorId)).id;

    return this.prisma.$transaction(async (tx) => {
      await tx.availabilitySchedule.update({
        where: { id: scheduleId },
        data: { timezone: dto.timezone },
      });

      await tx.availabilityRule.deleteMany({ where: { scheduleId } });

      if (dto.rules.length > 0) {
        await tx.availabilityRule.createMany({
          data: dto.rules.map((rule) => ({
            scheduleId,
            ownerId: actorId,
            weekday: rule.weekday,
            startMin: rule.startMin,
            endMin: rule.endMin,
          })),
        });
      }

      return tx.availabilitySchedule.findUniqueOrThrow({
        where: { id: scheduleId },
        include: {
          rules: { orderBy: [{ weekday: 'asc' }, { startMin: 'asc' }] },
        },
      });
    });
  }

  async upsertOverride(actorId: string, dto: UpsertDateOverrideDto) {
    const theDate = new Date(`${dto.theDate}T00:00:00.000Z`);

    if (Number.isNaN(theDate.getTime())) {
      throw new BadRequestException('theDate is not a real calendar date');
    }

    // An open day needs both bounds, in order. A closed day needs neither.
    const startMin = dto.isClosed ? null : (dto.startMin ?? null);
    const endMin = dto.isClosed ? null : (dto.endMin ?? null);

    if (!dto.isClosed) {
      if (startMin === null || endMin === null) {
        throw new BadRequestException(
          'An open date override needs both startMin and endMin',
        );
      }

      if (endMin <= startMin) {
        throw new BadRequestException('endMin must be after startMin');
      }
    }

    return this.prisma.dateOverride.upsert({
      where: { ownerId_theDate: { ownerId: actorId, theDate } },
      create: {
        ownerId: actorId,
        theDate,
        isClosed: dto.isClosed,
        startMin,
        endMin,
      },
      update: { isClosed: dto.isClosed, startMin, endMin },
    });
  }

  async removeOverride(actorId: string, date: string) {
    const theDate = new Date(`${date}T00:00:00.000Z`);

    if (Number.isNaN(theDate.getTime())) {
      throw new BadRequestException('date is not a real calendar date');
    }

    await mutateOwned(
      () =>
        this.prisma.dateOverride.deleteMany({
          where: { ownerId: actorId, theDate },
        }),
      'Date override',
    );
  }

  private async createDefault(actorId: string) {
    const profile = await this.prisma.profile.findUnique({
      where: { id: actorId },
      select: { timezone: true },
    });

    return this.prisma.availabilitySchedule.create({
      data: {
        ownerId: actorId,
        name: 'Working hours',
        timezone: profile?.timezone || 'UTC',
        isDefault: true,
        rules: {
          create: DEFAULT_RULES.map((rule) => ({
            ownerId: actorId,
            weekday: rule.weekday,
            startMin: rule.startMin,
            endMin: rule.endMin,
          })),
        },
      },
      include: {
        rules: { orderBy: [{ weekday: 'asc' }, { startMin: 'asc' }] },
      },
    });
  }

  /**
   * The database CHECK already rejects endMin <= startMin, but it would surface
   * as an opaque 500. Overlap is *not* rejected by the database at all, and two
   * overlapping windows on one weekday would silently produce duplicate slots.
   */
  private assertRulesCoherent(rules: AvailabilityRuleDto[]): void {
    for (const rule of rules) {
      if (rule.endMin <= rule.startMin) {
        throw new BadRequestException(
          `Weekday ${rule.weekday}: endMin must be after startMin`,
        );
      }
    }

    const byWeekday = new Map<number, AvailabilityRuleDto[]>();

    for (const rule of rules) {
      const list = byWeekday.get(rule.weekday) ?? [];
      list.push(rule);
      byWeekday.set(rule.weekday, list);
    }

    for (const [weekday, list] of byWeekday) {
      const sorted = [...list].sort((a, b) => a.startMin - b.startMin);

      for (let i = 1; i < sorted.length; i += 1) {
        if (sorted[i].startMin < sorted[i - 1].endMin) {
          throw new BadRequestException(
            `Weekday ${weekday}: availability windows overlap`,
          );
        }
      }
    }
  }
}
