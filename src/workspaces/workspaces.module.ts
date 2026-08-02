import { Module } from '@nestjs/common';

import { MailModule } from '../mail/mail.module';
import { PlansModule } from '../plans/plans.module';
import { WorkspacesController } from './workspaces.controller';
import { WorkspacesService } from './workspaces.service';

@Module({
  imports: [PlansModule, MailModule],
  controllers: [WorkspacesController],
  providers: [WorkspacesService],
  exports: [WorkspacesService],
})
export class WorkspacesModule {}
