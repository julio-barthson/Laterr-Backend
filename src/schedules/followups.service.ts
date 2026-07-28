import { Injectable } from '@nestjs/common';

import { mutateOwned, requireFound } from '../common/ownership';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateFollowupDto, ReplyFollowupDto } from './dto/followup.dto';

/**
 * Post-event AI check-ins. The original policy was a single FOR ALL on
 * `user_id = auth.uid()`, so every operation here scopes on the acting user.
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
}
