import { IsEnum, IsOptional } from 'class-validator';

import { ScheduleCategory, ScheduleStatus } from '../../generated/prisma/enums';

export class ListSchedulesQueryDto {
  @IsOptional()
  @IsEnum(ScheduleCategory)
  category?: ScheduleCategory;

  @IsOptional()
  @IsEnum(ScheduleStatus)
  status?: ScheduleStatus;
}
