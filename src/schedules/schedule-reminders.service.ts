import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';

import { formatInTz } from '../booking/tz';
import type { EnvironmentVariables } from '../config/env.validation';
import { MailService } from '../mail/mail.service';
import { scheduleReminderEmail } from '../mail/templates/outreach';
import { UnsubscribeService } from '../mail/unsubscribe.service';
import { PrismaService } from '../prisma/prisma.service';

/** Schedules examined per sweep. Bounds the work when a backlog builds up. */
const BATCH_SIZE = 100;

/**
 * Reminders for personal schedules — rent, flights, meetings.
 *
 * Bookings have had reminders since the booking sweep landed; the entity the
 * product is actually named after had none. This is that gap.
 *
 * Unprompted outreach, so unlike the booking reminder it honours
 * `Profile.outreachOptOut` and carries a one-click unsubscribe.
 */
@Injectable()
export class ScheduleRemindersService {
  private readonly logger = new Logger(ScheduleRemindersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly mail: MailService,
    private readonly unsubscribe: UnsubscribeService,
  ) {}

  private get enabled(): boolean {
    return this.config.get('SCHEDULE_REMINDERS_ENABLED', { infer: true });
  }

  private get leadMinutes(): number {
    return this.config.get('SCHEDULE_REMINDER_LEAD_MINUTES', { infer: true });
  }

  @Cron(CronExpression.EVERY_5_MINUTES, { name: 'schedule-reminders' })
  async sweep(): Promise<void> {
    if (!this.enabled) return;

    try {
      const sent = await this.sendDueReminders();

      if (sent > 0) {
        this.logger.log(`Sent ${sent} schedule reminder(s)`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Schedule reminder sweep failed: ${message}`);
    }
  }

  async sendDueReminders(now = new Date()): Promise<number> {
    const lead = this.leadMinutes;
    const dueBy = new Date(now.getTime() + lead * 60_000);

    const candidates = await this.prisma.schedule.findMany({
      where: {
        reminderSentAt: null,
        status: 'upcoming',
        startsAt: { gt: now, lte: dueBy },
      },
      select: {
        id: true,
        userId: true,
        title: true,
        category: true,
        startsAt: true,
        createdAt: true,
        location: true,
        meetingUrl: true,
        notes: true,
      },
      orderBy: { startsAt: 'asc' },
      take: BATCH_SIZE,
    });

    let sent = 0;

    for (const schedule of candidates) {
      // Created after the reminder point had already passed — they were looking
      // at it moments ago, so a "reminder" is just an echo.
      if (
        schedule.createdAt.getTime() >
        schedule.startsAt.getTime() - lead * 60_000
      ) {
        await this.claim(schedule.id, now);
        continue;
      }

      // Claimed before the opt-out check so an opted-out schedule is settled
      // once rather than reconsidered on every sweep for the rest of its life.
      if (!(await this.claim(schedule.id, now))) continue;

      if (!(await this.unsubscribe.allowsOutreach(schedule.userId))) continue;

      const user = await this.prisma.user.findUnique({
        where: { id: schedule.userId },
        select: {
          email: true,
          profile: { select: { displayName: true, timezone: true } },
        },
      });

      if (!user) continue;

      const frontend = this.config
        .get('FRONTEND_URL', { infer: true })
        .replace(/\/$/, '');

      const timezone = user.profile?.timezone ?? 'UTC';

      const delivered = await this.mail.send({
        to: user.email,
        toName: user.profile?.displayName ?? undefined,
        retry: true,
        unsubscribeUrl: this.unsubscribe.url(schedule.userId),
        ...scheduleReminderEmail({
          title: schedule.title,
          when: formatInTz(schedule.startsAt, timezone, {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
            timeZoneName: 'short',
          }),
          category: schedule.category,
          location: schedule.location ?? undefined,
          meetingUrl: schedule.meetingUrl ?? undefined,
          notes: schedule.notes ?? undefined,
          scheduleUrl: `${frontend}/schedules/${schedule.id}`,
          leadLabel: describeLead(lead),
          unsubscribeUrl: this.unsubscribe.url(schedule.userId),
          supportEmail: this.mail.supportEmail,
        }),
      });

      if (delivered) {
        sent += 1;
      } else {
        // Hand it back so a later sweep retries rather than recording a
        // reminder that never arrived.
        await this.release(schedule.id);
      }
    }

    return sent;
  }

  /** Atomic claim, so two instances sweeping at once cannot both send. */
  private async claim(scheduleId: string, now: Date): Promise<boolean> {
    const { count } = await this.prisma.schedule.updateMany({
      where: { id: scheduleId, reminderSentAt: null },
      data: { reminderSentAt: now },
    });

    return count === 1;
  }

  private async release(scheduleId: string): Promise<void> {
    await this.prisma.schedule.updateMany({
      where: { id: scheduleId },
      data: { reminderSentAt: null },
    });
  }
}

/** "in 1 hour", "in 24 hours", "in 30 minutes". */
export function describeLead(minutes: number): string {
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return days === 1 ? 'in 24 hours' : `in ${days} days`;
  }

  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? 'in 1 hour' : `in ${hours} hours`;
  }

  return `in ${minutes} minutes`;
}
