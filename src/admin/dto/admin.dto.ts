import { IsEnum, IsIn } from 'class-validator';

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
