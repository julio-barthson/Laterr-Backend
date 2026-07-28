import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsIn,
  IsString,
  Length,
  MaxLength,
} from 'class-validator';

import { WorkspaceKind, WorkspaceRole } from '../../generated/prisma/enums';
import { trim, trimLower } from '../../common/transforms';

export class CreateWorkspaceDto {
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name!: string;

  @IsEnum(WorkspaceKind)
  kind!: WorkspaceKind;
}

export class UpdateWorkspaceDto {
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name!: string;
}

export class InviteToWorkspaceDto {
  @Transform(trimLower)
  @IsEmail()
  @MaxLength(200)
  email!: string;

  @IsEnum(WorkspaceRole)
  role: WorkspaceRole = WorkspaceRole.member;
}

export class AcceptInviteDto {
  @Transform(trim)
  @IsString()
  @Length(4, 64)
  code!: string;
}

/**
 * Only `admin` and `member` are accepted here. Promoting someone to workspace
 * owner is a transfer of the whole workspace, not a role edit, and the original
 * had no route for it — see the authorization matrix.
 */
export class UpdateMemberRoleDto {
  @IsIn([WorkspaceRole.admin, WorkspaceRole.member])
  role!: 'admin' | 'member';
}
