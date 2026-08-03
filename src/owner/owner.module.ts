import { Module } from '@nestjs/common';

import { AdminModule } from '../admin/admin.module';
import { AuthModule } from '../auth/auth.module';
import { BookingModule } from '../booking/booking.module';
import { MailModule } from '../mail/mail.module';
import { OwnerAccessController, OwnerController } from './owner.controller';
import { OwnerService } from './owner.service';

@Module({
  // BookingModule and MailModule so deleting a user can warn the people who had
  // booked them, and tell the account holder before their address disappears.
  imports: [AdminModule, AuthModule, BookingModule, MailModule],
  controllers: [OwnerController, OwnerAccessController],
  providers: [OwnerService],
})
export class OwnerModule {}
