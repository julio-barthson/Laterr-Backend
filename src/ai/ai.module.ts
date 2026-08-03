import { Module } from '@nestjs/common';

import { AvailabilityModule } from '../availability/availability.module';
import { BookingModule } from '../booking/booking.module';
import { EventTypesModule } from '../event-types/event-types.module';
import { MailModule } from '../mail/mail.module';
import { ProfilesModule } from '../profiles/profiles.module';
import { RolesDomainModule } from '../roles/roles-domain.module';
import { SchedulesModule } from '../schedules/schedules.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { AiToolsService } from './ai-tools.service';
import { AiUsageService } from './ai-usage.service';
import { CheckInSweeperService } from './checkin-sweeper.service';
import { TranscriptionService } from './transcription.service';

/**
 * The AI surface composes every domain module rather than touching Prisma.
 *
 * That is the point: a tool reaches the database only through a service that
 * already scopes on the acting user, so the assistant inherits the same
 * authorization as the REST API instead of getting a second, weaker path to the
 * same rows.
 */
@Module({
  imports: [
    SchedulesModule,
    EventTypesModule,
    AvailabilityModule,
    BookingModule,
    ProfilesModule,
    SubscriptionsModule,
    WorkspacesModule,
    RolesDomainModule,
    // For delivering post-event check-ins by email, and for the opt-out that
    // gates them.
    MailModule,
  ],
  controllers: [AiController],
  providers: [
    AiService,
    AiToolsService,
    AiUsageService,
    CheckInSweeperService,
    TranscriptionService,
  ],
})
export class AiModule {}
