import { ConflictException, Injectable } from '@nestjs/common';

import { requireFound } from '../common/ownership';
import { PrismaService } from '../prisma/prisma.service';
import { UploadsService } from '../uploads/uploads.service';
import type { UpdateProfileDto } from './dto/update-profile.dto';

/**
 * The six columns the original `public_profiles` view exposed. `phone` is
 * absent by construction — two migrations were spent removing it from public
 * reach via column grants, and selecting the whole record would undo that.
 */
const PUBLIC_PROFILE_SELECT = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  persona: true,
  timezone: true,
} as const;

@Injectable()
export class ProfilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly uploads: UploadsService,
  ) {}

  /** The caller's own profile, including phone. */
  async findOwn(actorId: string) {
    const profile = await this.prisma.profile.findUnique({
      where: { id: actorId },
    });

    return requireFound(profile, 'Profile');
  }

  async updateOwn(actorId: string, dto: UpdateProfileDto) {
    if (dto.username) {
      const taken = await this.prisma.profile.findFirst({
        where: { username: dto.username, NOT: { id: actorId } },
        select: { id: true },
      });

      if (taken) {
        throw new ConflictException('That username is already taken');
      }
    }

    // Read before writing so the old object can be cleaned up. Only when the
    // avatar is actually changing — an unrelated update must not touch storage.
    const previous =
      dto.avatarUrl !== undefined
        ? await this.prisma.profile.findUnique({
            where: { id: actorId },
            select: { avatarUrl: true },
          })
        : null;

    const updated = await this.prisma.profile.update({
      where: { id: actorId },
      data: {
        username: dto.username,
        displayName: dto.displayName,
        avatarUrl: dto.avatarUrl,
        persona: dto.persona,
        timezone: dto.timezone,
        phone: dto.phone,
      },
    });

    // After the row is committed, and never awaited into the response path: the
    // profile is the source of truth, so a storage failure must not fail the
    // update or slow it down. Worst case is an orphaned object.
    if (previous?.avatarUrl && previous.avatarUrl !== updated.avatarUrl) {
      void this.uploads.deleteAvatar(actorId, previous.avatarUrl);
    }

    return updated;
  }

  /**
   * Public lookup for the booking pages. Replaces the `public_profiles` view.
   *
   * The view filtered on `username IS NOT NULL`, which is both the visibility
   * rule and the reason lookup is by username rather than id: a profile with no
   * username has no public page.
   */
  async findPublicByUsername(username: string) {
    const profile = await this.prisma.profile.findFirst({
      where: { username: username.toLowerCase() },
      select: PUBLIC_PROFILE_SELECT,
    });

    return requireFound(profile, 'Profile');
  }

  /** Whether a username is free. Used by the settings form. */
  async isUsernameAvailable(username: string, actorId: string) {
    const taken = await this.prisma.profile.findFirst({
      where: { username: username.toLowerCase(), NOT: { id: actorId } },
      select: { id: true },
    });

    return { username: username.toLowerCase(), available: !taken };
  }
}
