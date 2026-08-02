import { Injectable } from '@nestjs/common';

import { mutateOwned, requireFound } from '../common/ownership';
import { PrismaService } from '../prisma/prisma.service';
import { ScheduleStatus } from '../generated/prisma/enums';
import { isCheckInDue, sweepWindow } from './checkin-timing';
import type { CreateFollowupDto, ReplyFollowupDto } from './dto/followup.dto';

/** Schedules examined per sweep. Bounds the work when a backlog builds up. */
const SWEEP_BATCH_SIZE = 50;

/**
 * Post-event AI check-ins. The original policy was a single FOR ALL on
 * `user_id = auth.uid()`, so every operation here scopes on the acting user.
 *
 * The sweep methods at the bottom are the exception: they act for the system
 * rather than a user, so they take no actor and are only reachable from the
 * background job, never from a controller.
 */
@Injectable()
export class FollowupsService {
  constructor(private readonly prisma: PrismaService) {}

  list(actorId: string, limit = 50) {
    return this.prisma.followup.findMany({
      where: { userId: actorId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: {
        schedule: {
          select: { id: true, title: true, category: true, startsAt: true },
        },
      },
    });
  }

  async create(actorId: string, dto: CreateFollowupDto) {
    // The schedule must belong to the caller, or a follow-up could be attached
    // to someone else's event.
    const schedule = await this.prisma.schedule.findFirst({
      where: { id: dto.scheduleId, userId: actorId },
      select: { id: true },
    });

    requireFound(schedule, 'Schedule');

    return this.prisma.followup.create({
      data: {
        userId: actorId,
        scheduleId: dto.scheduleId,
        message: dto.message,
        quickReplies: dto.quickReplies ?? undefined,
      },
    });
  }

  async reply(actorId: string, id: string, dto: ReplyFollowupDto) {
    await mutateOwned(
      () =>
        this.prisma.followup.updateMany({
          where: { id, userId: actorId },
          data: {
            userReply: dto.userReply,
            // Only written when supplied, so recording a reply from somewhere
            // without an AI response (the `reply_to_followup` tool) does not
            // blank one already stored.
            ...(dto.aiReply !== undefined ? { aiReply: dto.aiReply } : {}),
          },
        }),
      'Follow-up',
    );

    return this.findOne(actorId, id);
  }

  async remove(actorId: string, id: string) {
    await mutateOwned(
      () => this.prisma.followup.deleteMany({ where: { id, userId: actorId } }),
      'Follow-up',
    );
  }

  private async findOne(actorId: string, id: string) {
    const followup = await this.prisma.followup.findFirst({
      where: { id, userId: actorId },
    });

    return requireFound(followup, 'Follow-up');
  }

  // -------------------------------------------------------------------------
  // Background sweep. System-acted, so no actorId — see the class comment.
  // -------------------------------------------------------------------------

  /**
   * Schedules whose check-in has come due and has not been claimed.
   *
   * The category-specific delay cannot be expressed in the WHERE clause without
   * a CASE over five values, so the query casts a wide net on `endsAt` and
   * `isCheckInDue` makes the per-row decision.
   */
  async findDueForCheckIn(now: Date, maxAgeMinutes: number) {
    const { endedAfter, endedBefore } = sweepWindow(now, maxAgeMinutes);

    const candidates = await this.prisma.schedule.findMany({
      where: {
        followupSentAt: null,
        // A cancelled event has nothing to debrief, and an upcoming one has not
        // happened. `done` and `rescheduled` both describe something that ran.
        status: { in: [ScheduleStatus.done, ScheduleStatus.rescheduled] },
        startsAt: { lt: endedBefore },
        // Open-ended schedules have a null endsAt and are filtered in memory,
        // where the assumed duration is applied.
        OR: [{ endsAt: null }, { endsAt: { gte: endedAfter } }],
      },
      select: {
        id: true,
        userId: true,
        category: true,
        title: true,
        location: true,
        recipient: true,
        startsAt: true,
        endsAt: true,
      },
      orderBy: { startsAt: 'desc' },
      take: SWEEP_BATCH_SIZE,
    });

    return candidates.filter((schedule) =>
      isCheckInDue(schedule, now, maxAgeMinutes),
    );
  }

  /**
   * Take exclusive ownership of one check-in.
   *
   * `followupSentAt: null` in the WHERE clause is the whole mechanism: the
   * update is atomic, so if two instances sweep at once exactly one sees a
   * count of 1. Same approach as the booking reminders.
   */
  async claimCheckIn(scheduleId: string, now: Date): Promise<boolean> {
    const { count } = await this.prisma.schedule.updateMany({
      where: { id: scheduleId, followupSentAt: null },
      data: { followupSentAt: now },
    });

    return count === 1;
  }

  /** Hand a claim back so a later sweep can retry after a failed draft. */
  async releaseCheckIn(scheduleId: string): Promise<void> {
    await this.prisma.schedule.updateMany({
      where: { id: scheduleId },
      data: { followupSentAt: null },
    });
  }

  /** Persist a swept check-in. Bypasses the ownership check in `create`. */
  async recordCheckIn(input: {
    userId: string;
    scheduleId: string;
    message: string;
    quickReplies?: string[];
  }) {
    return this.prisma.followup.create({
      data: {
        userId: input.userId,
        scheduleId: input.scheduleId,
        message: input.message,
        quickReplies: input.quickReplies ?? undefined,
      },
    });
  }
}
