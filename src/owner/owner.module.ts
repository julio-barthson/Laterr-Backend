import { Module } from '@nestjs/common';

import { AdminModule } from '../admin/admin.module';
import { AuthModule } from '../auth/auth.module';
import { OwnerAccessController, OwnerController } from './owner.controller';
import { OwnerService } from './owner.service';

@Module({
  imports: [AdminModule, AuthModule],
  controllers: [OwnerController, OwnerAccessController],
  providers: [OwnerService],
})
export class OwnerModule {}
