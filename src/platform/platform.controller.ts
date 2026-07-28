import { Controller, Get } from '@nestjs/common';

import { Public } from '../auth/decorators/public.decorator';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Read-only view of the singleton platform_settings row.
 *
 * Public on purpose: the original policy was `USING (true)` because maintenance
 * mode and the broadcast banner have to render on logged-out pages too. Owner
 * writes live on OwnerController.
 */
@Controller('platform')
export class PlatformController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get('settings')
  async settings() {
    const row = await this.prisma.platformSettings.findUnique({
      where: { id: 1 },
      select: {
        maintenanceMode: true,
        maintenanceMessage: true,
        broadcastActive: true,
        broadcastTitle: true,
        broadcastBody: true,
        broadcastVariant: true,
      },
    });

    // The migration seeds id = 1, but a defensive default keeps the shell
    // rendering rather than 500ing if that row is ever missing.
    return (
      row ?? {
        maintenanceMode: false,
        maintenanceMessage: null,
        broadcastActive: false,
        broadcastTitle: null,
        broadcastBody: null,
        broadcastVariant: 'info',
      }
    );
  }

  /**
   * Announcements visible to the caller.
   *
   * Authenticated, not public: the original policy was
   * `TO authenticated USING (active AND (ends_at IS NULL OR ends_at > now()))`.
   * Both halves of that predicate are reproduced here — an announcement past its
   * end date stays in the table for the owner console but stops rendering.
   */
  @Get('announcements')
  announcements() {
    const now = new Date();

    return this.prisma.announcement.findMany({
      where: {
        active: true,
        startsAt: { lte: now },
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        title: true,
        body: true,
        variant: true,
        createdAt: true,
      },
    });
  }
}
