import { Module } from '@nestjs/common';

import { MailModule } from '../mail/mail.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { FollowupsController } from './followups.controller';
import { FollowupsService } from './followups.service';
import { ScheduleRemindersService } from './schedule-reminders.service';
import { SchedulesController } from './schedules.controller';
import { SchedulesService } from './schedules.service';

@Module({
  imports: [SubscriptionsModule, MailModule],
  controllers: [SchedulesController, FollowupsController],
  providers: [SchedulesService, FollowupsService, ScheduleRemindersService],
  exports: [SchedulesService, FollowupsService],
})
export class SchedulesModule {}
