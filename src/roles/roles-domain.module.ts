import { Module } from '@nestjs/common';

import { MailModule } from '../mail/mail.module';
import { PlansModule } from '../plans/plans.module';
import { RoleRequestMailService } from './role-request-mail.service';
import { RolesController } from './roles.controller';
import { RolesService } from './roles.service';

/**
 * Named RolesDomainModule rather than RolesModule to avoid confusion with the
 * platform-role RolesGuard registered in AuthModule.
 */
@Module({
  imports: [PlansModule, MailModule],
  controllers: [RolesController],
  providers: [RolesService, RoleRequestMailService],
  exports: [RolesService, RoleRequestMailService],
})
export class RolesDomainModule {}
