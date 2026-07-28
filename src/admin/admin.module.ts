import { Module } from '@nestjs/common';

import { RolesDomainModule } from '../roles/roles-domain.module';
import { AdminAccessController, AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AuditService } from './audit.service';
import { PlatformRoleService } from './platform-role.service';

@Module({
  imports: [RolesDomainModule],
  controllers: [AdminController, AdminAccessController],
  providers: [AdminService, AuditService, PlatformRoleService],
  exports: [AuditService, PlatformRoleService],
})
export class AdminModule {}
