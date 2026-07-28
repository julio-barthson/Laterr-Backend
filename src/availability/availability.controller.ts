import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Put,
} from '@nestjs/common';

import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AvailabilityService } from './availability.service';
import {
  SaveAvailabilityDto,
  UpsertDateOverrideDto,
} from './dto/availability.dto';

@Controller('availability')
export class AvailabilityController {
  constructor(private readonly availability: AvailabilityService) {}

  /** Creates the default Mon–Fri 9–5 schedule on first access. */
  @Get()
  findOwn(@CurrentUser() user: AuthenticatedUser) {
    return this.availability.findOwn(user.id);
  }

  /** PUT, not PATCH — the rule set is replaced wholesale. */
  @Put()
  save(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SaveAvailabilityDto,
  ) {
    return this.availability.save(user.id, dto);
  }

  @Put('overrides')
  upsertOverride(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpsertDateOverrideDto,
  ) {
    return this.availability.upsertOverride(user.id, dto);
  }

  @Delete('overrides/:date')
  @HttpCode(HttpStatus.NO_CONTENT)
  removeOverride(
    @CurrentUser() user: AuthenticatedUser,
    @Param('date') date: string,
  ) {
    return this.availability.removeOverride(user.id, date);
  }
}
