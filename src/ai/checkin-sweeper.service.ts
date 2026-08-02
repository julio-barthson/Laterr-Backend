import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';

import type { EnvironmentVariables } from '../config/env.validation';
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
  ) {}

  private get enabled(): boolean {
    return this.config.get('FOLLOWUPS_ENABLED', { infer: true });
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
}
