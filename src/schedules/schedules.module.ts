import { Module } from '@nestjs/common';

import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { FollowupsController } from './followups.controller';
import { FollowupsService } from './followups.service';
import { SchedulesController } from './schedules.controller';
import { SchedulesService } from './schedules.service';

@Module({
  imports: [SubscriptionsModule],
  controllers: [SchedulesController, FollowupsController],
  providers: [SchedulesService, FollowupsService],
  exports: [SchedulesService, FollowupsService],
})
export class SchedulesModule {}
