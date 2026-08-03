import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';

import type { EnvironmentVariables } from '../config/env.validation';
import { MailService } from '../mail/mail.service';
import { checkInEmail } from '../mail/templates/outreach';
import { UnsubscribeService } from '../mail/unsubscribe.service';
import { PrismaService } from '../prisma/prisma.service';
import { FollowupsService } from '../schedules/followups.service';
import { AiService } from './ai.service';

/**
 * The post-event check-in engine from the PRD (§4.1).
 *
 * Until now a follow-up only existed if the user pressed a button on the
 * schedule detail page, which is the opposite of what the product promises —
 * the whole point is that Laterr reaches out unprompted. This sweeps for
 * schedules whose category-specific delay has elapsed and drafts one.
 *
 * Lives in the AI module rather than beside the schedules it reads because
 * AiModule already imports SchedulesModule; the reverse would be a cycle.
 */
@Injectable()
export class CheckInSweeperService {
  private readonly logger = new Logger(CheckInSweeperService.name);

  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly followups: FollowupsService,
    private readonly ai: AiService,
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly unsubscribe: UnsubscribeService,
  ) {}

  private get enabled(): boolean {
    return this.config.get('FOLLOWUPS_ENABLED', { infer: true });
  }

  private get emailEnabled(): boolean {
    return this.config.get('CHECKIN_EMAILS_ENABLED', { infer: true });
  }

  private get maxAgeMinutes(): number {
    return this.config.get('FOLLOWUP_MAX_AGE_MINUTES', { infer: true });
  }

  /**
   * Every five minutes, matching the reminder sweep. The shortest delay is ten
   * minutes, so a check-in lands at worst five minutes late — imperceptible in
   * a message that opens "hope that went well".
   */
  @Cron(CronExpression.EVERY_5_MINUTES, { name: 'post-event-checkins' })
  async sweep(): Promise<void> {
    if (!this.enabled) return;

    // Every draft is a model call. With no key configured they would all throw
    // one after another, so the sweep is skipped wholesale instead.
    if (!this.ai.configured) return;

    try {
      const sent = await this.sendDueCheckIns();

      if (sent > 0) {
        this.logger.log(`Drafted ${sent} post-event check-in(s)`);
      }
    } catch (error) {
      // A throw out of a cron handler is an unhandled rejection, and the next
      // sweep is only five minutes away.
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Check-in sweep failed: ${message}`);
    }
  }

  async sendDueCheckIns(now = new Date()): Promise<number> {
    const due = await this.followups.findDueForCheckIn(now, this.maxAgeMinutes);

    let sent = 0;

    for (const schedule of due) {
      // Claim before drafting, not after. Drafting is a slow network call, and
      // an unclaimed row would be picked up again by an overlapping sweep and
      // billed twice.
      if (!(await this.followups.claimCheckIn(schedule.id, now))) continue;

      try {
        const drafted = await this.ai.draftFollowup(schedule.userId, {
          category: schedule.category,
          title: schedule.title,
          location: schedule.location,
          recipient: schedule.recipient,
        });

        await this.followups.recordCheckIn({
          userId: schedule.userId,
          scheduleId: schedule.id,
          message: drafted.message,
          quickReplies: drafted.quick_replies,
        });

        // The in-app row is the record; the email is delivery. Emailing is
        // best-effort and never fails the draft — the check-in still exists in
        // Laterr whether or not the message left the building.
        await this.emailCheckIn(
          schedule.userId,
          schedule.id,
          schedule.title,
          drafted.message,
        );

        sent += 1;
      } catch (error) {
        // One user being over their AI budget, or one malformed draft, must not
        // stop the rest of the batch. The claim goes back so a later sweep can
        // retry — bounded by the age floor, which eventually lets it lapse.
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Check-in for schedule ${schedule.id} failed: ${message}`,
        );

        await this.followups.releaseCheckIn(schedule.id);
      }
    }

    return sent;
  }

  /**
   * Deliver a drafted check-in by email.
   *
   * Unprompted outreach, so it is gated three ways: the deployment must have
   * opted in, the user must not have opted out, and the message carries a
   * one-click unsubscribe. The product promises Laterr "reaches out
   * unprompted" — this is what makes that true for someone who is not sitting
   * in the app, and the gates are what keep it from becoming spam.
   */
  private async emailCheckIn(
    userId: string,
    scheduleId: string,
    scheduleTitle: string,
    message: string,
  ): Promise<void> {
    if (!this.emailEnabled) return;

    try {
      if (!(await this.unsubscribe.allowsOutreach(userId))) return;

      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: {
          email: true,
          profile: { select: { displayName: true } },
        },
      });

      if (!user) return;

      const frontend = this.config
        .get('FRONTEND_URL', { infer: true })
        .replace(/\/$/, '');

      await this.mail.send({
        to: user.email,
        toName: user.profile?.displayName ?? undefined,
        retry: true,
        unsubscribeUrl: this.unsubscribe.url(userId),
        ...checkInEmail({
          message,
          scheduleTitle,
          replyUrl: `${frontend}/schedules/${scheduleId}`,
          unsubscribeUrl: this.unsubscribe.url(userId),
          supportEmail: this.mail.supportEmail,
        }),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Could not email check-in for ${scheduleId}: ${detail}`);
    }
  }
}
