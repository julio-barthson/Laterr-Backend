import { Type } from 'class-transformer';
import { IsEnum, IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

import { AppRole, PlanTier, SubStatus } from '../../generated/prisma/enums';

/**
 * `owner` is not settable. The original's enum was
 * `["admin","member","executive_staff"]`, and letting an admin grant themselves
 * platform ownership would make the owner console reachable by every admin.
 */
export class SetUserRoleDto {
  @IsIn([AppRole.admin, AppRole.member, AppRole.executive_staff])
  role!: 'admin' | 'member' | 'executive_staff';

  @IsIn(['grant', 'revoke'])
  action!: 'grant' | 'revoke';
}

export class UpdateSubscriptionDto {
  @IsEnum(PlanTier)
  plan!: PlanTier;

  @IsEnum(SubStatus)
  status!: SubStatus;
}

export class AuditLogQueryDto {
  /**
   * Bounded in the DTO rather than clamped in the service. The owner console's
   * equivalent clamps, which silently returns 500 rows for `limit=99999`; a
   * rejected request is clearer than a quietly different one.
   */
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  limit = 200;
}
