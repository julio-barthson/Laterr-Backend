import { Module } from '@nestjs/common';

import { PlansModule } from '../plans/plans.module';
import { RolesController } from './roles.controller';
import { RolesService } from './roles.service';

/**
 * Named RolesDomainModule rather than RolesModule to avoid confusion with the
 * platform-role RolesGuard registered in AuthModule.
 */
@Module({
  imports: [PlansModule],
  controllers: [RolesController],
  providers: [RolesService],
  exports: [RolesService],
})
export class RolesDomainModule {}
