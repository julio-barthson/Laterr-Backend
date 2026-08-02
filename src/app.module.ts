import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';

import { AppThrottlerGuard } from './common/guards/app-throttler.guard';

import { AdminModule } from './admin/admin.module';
import { AiModule } from './ai/ai.module';
import { AuthModule } from './auth/auth.module';
import { AvailabilityModule } from './availability/availability.module';
import { BillingModule } from './billing/billing.module';
import { BookingModule } from './booking/booking.module';
import { CalendarModule } from './calendar/calendar.module';
import { EventTypesModule } from './event-types/event-types.module';
import { OwnerModule } from './owner/owner.module';
import { PlansModule } from './plans/plans.module';
import { PlatformModule } from './platform/platform.module';
import { ProfilesModule } from './profiles/profiles.module';
import { RolesDomainModule } from './roles/roles-domain.module';
import { SchedulesModule } from './schedules/schedules.module';
import { SubscriptionsModule } from './subscriptions/subscriptions.module';
import { UploadsModule } from './uploads/uploads.module';
import { WorkspacesModule } from './workspaces/workspaces.module';
import { HealthController } from './health/health.controller';
import { PrismaModule } from './prisma/prisma.module';
import { validateEnv } from './config/env.validation';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
    }),
    // Baseline limit for every route. The public booking endpoints get a
    // tighter, per-IP+email limit of their own in Phase 3.
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 120 }]),
    // Drives the booking reminder sweep. Safe on more than one instance: the
    // sweep claims each reminder with an atomic conditional update rather than
    // assuming it is the only scheduler running.
    ScheduleModule.forRoot(),
    PrismaModule,
    AuthModule,
    ProfilesModule,
    SubscriptionsModule,
    EventTypesModule,
    AvailabilityModule,
    SchedulesModule,
    BillingModule,
    BookingModule,
    CalendarModule,
    PlansModule,
    WorkspacesModule,
    RolesDomainModule,
    AdminModule,
    OwnerModule,
    AiModule,
    UploadsModule,
    PlatformModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: AppThrottlerGuard }],
})
export class AppModule {}
