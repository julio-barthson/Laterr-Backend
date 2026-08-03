import {
  ConflictException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';

import type { EnvironmentVariables } from '../config/env.validation';
import type { AppRole } from '../generated/prisma/enums';
import { AccountMailService } from '../mail/account-mail.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedUser } from './auth.types';
import type { RegisterDto } from './dto/register.dto';
import type { GoogleIdentity } from './strategies/google.strategy';

/**
 * OWASP-recommended argon2id parameters. argon2id resists both GPU and
 * side-channel attacks, unlike argon2i or argon2d alone.
 */
export const ARGON2_OPTIONS: argon2.HashOptions = {
  type: argon2.argon2id,
  memoryCost: 19456, // 19 MiB
  timeCost: 2,
  parallelism: 1,
};

/**
 * A real argon2id hash of a random value, used to equalise timing between "no
 * such user" and "wrong password". Without it, login latency reveals which
 * emails are registered.
 *
 * It must be a genuine hash: a hand-written constant would fail argon2's
 * format parse and return almost instantly, which is precisely the timing
 * difference this exists to remove. Computed once, lazily, and cached.
 */
let dummyHashPromise: Promise<string> | null = null;

function getDummyHash(): Promise<string> {
  dummyHashPromise ??= argon2.hash(
    randomBytes(32).toString('hex'),
    ARGON2_OPTIONS,
  );

  return dummyHashPromise;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly accountMail: AccountMailService,
  ) {}

  /**
   * Replaces the handle_new_user trigger. Everything happens in one
   * transaction: a user without a profile, subscription, or role row would be
   * a broken account, and the trigger guaranteed atomicity for free.
   */
  async register(dto: RegisterDto): Promise<AuthenticatedUser> {
    const existing = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException('An account with that email already exists');
    }

    const passwordHash = await argon2.hash(dto.password, ARGON2_OPTIONS);

    // Mirrors the trigger: a taken username is dropped rather than rejected,
    // so signup never fails on a name clash. The user sets one later.
    const username = dto.username
      ? await this.claimUsername(dto.username)
      : null;

    const displayName =
      dto.displayName?.trim() || dto.email.split('@')[0] || null;

    const roles = this.rolesForNewUser(dto.email);

    const user = await this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email: dto.email,
          passwordHash,
          profile: {
            create: {
              username,
              displayName,
              phone: dto.phone || null,
              timezone: dto.timezone || 'UTC',
            },
          },
          subscription: {
            create: { plan: 'trial', status: 'trialing' },
          },
          roles: {
            create: roles.map((role) => ({ role })),
          },
        },
        select: { id: true, email: true },
      });

      return created;
    });

    if (roles.includes('owner')) {
      this.logger.log(`Granted platform owner role to ${user.email}`);
    }

    return { id: user.id, email: user.email, roles };
  }

  /**
   * Verify credentials. Returns the same 401 for an unknown email and a wrong
   * password, and burns comparable CPU in both branches.
   */
  async validateCredentials(
    email: string,
    password: string,
  ): Promise<AuthenticatedUser> {
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        passwordHash: true,
        roles: { select: { role: true } },
      },
    });

    if (!user?.passwordHash) {
      // Verify against a real hash so response time does not reveal whether
      // the account exists, or whether it is Google-only with no password set.
      await argon2.verify(await getDummyHash(), password).catch(() => false);
      throw new UnauthorizedException('Invalid email or password');
    }

    const valid = await argon2
      .verify(user.passwordHash, password)
      .catch(() => false);

    if (!valid) {
      throw new UnauthorizedException('Invalid email or password');
    }

    return {
      id: user.id,
      email: user.email,
      roles: user.roles.map((r) => r.role),
    };
  }

  /**
   * Find or create the account behind a Google identity.
   *
   * Linking is by verified email: if a password account already exists with
   * that address, the Google id is attached to it rather than creating a
   * duplicate. An *unverified* Google email is never linked — that would let
   * anyone who can create a Google account with someone's address take over
   * their password account.
   */
  async findOrCreateGoogleUser(
    identity: GoogleIdentity,
  ): Promise<AuthenticatedUser> {
    const byGoogleId = await this.prisma.user.findUnique({
      where: { googleId: identity.googleId },
      select: { id: true, email: true, roles: { select: { role: true } } },
    });

    if (byGoogleId) {
      return {
        id: byGoogleId.id,
        email: byGoogleId.email,
        roles: byGoogleId.roles.map((r) => r.role),
      };
    }

    const byEmail = await this.prisma.user.findUnique({
      where: { email: identity.email },
      select: { id: true, email: true, roles: { select: { role: true } } },
    });

    if (byEmail) {
      if (!identity.emailVerified) {
        throw new UnauthorizedException(
          'Google has not verified this email address',
        );
      }

      await this.prisma.user.update({
        where: { id: byEmail.id },
        data: { googleId: identity.googleId, emailVerifiedAt: new Date() },
      });

      // A second way into an existing account is exactly the kind of change its
      // owner should hear about unprompted, even though the linking itself is
      // safe — it only happens on an address Google has verified as theirs.
      this.accountMail.sendGoogleLinked(byEmail.email, identity.email);

      return {
        id: byEmail.id,
        email: byEmail.email,
        roles: byEmail.roles.map((r) => r.role),
      };
    }

    const roles = this.rolesForNewUser(identity.email);

    const created = await this.prisma.user.create({
      data: {
        email: identity.email,
        googleId: identity.googleId,
        emailVerifiedAt: identity.emailVerified ? new Date() : null,
        profile: {
          create: {
            displayName: identity.displayName ?? identity.email.split('@')[0],
            avatarUrl: identity.avatarUrl,
          },
        },
        subscription: { create: { plan: 'trial', status: 'trialing' } },
        roles: { create: roles.map((role) => ({ role })) },
      },
      select: { id: true, email: true },
    });

    return { id: created.id, email: created.email, roles };
  }

  /** Current roles straight from the database, bypassing the access token. */
  async currentRoles(userId: string): Promise<AppRole[]> {
    const rows = await this.prisma.userRole.findMany({
      where: { userId },
      select: { role: true },
    });

    return rows.map((r) => r.role);
  }

  /**
   * The parts of the session that the access token cannot be trusted to carry
   * because they change mid-session: roles, and whether the email has been
   * verified. Both are read fresh so /auth/me reflects a role revoked or a
   * verification link followed since the token was minted.
   *
   * `hasPassword` tells the client whether to render "change password" or "set
   * a password" — a Google-only account has no current password to ask for.
   */
  async currentState(userId: string): Promise<{
    roles: AppRole[];
    emailVerified: boolean;
    hasPassword: boolean;
  }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        emailVerifiedAt: true,
        passwordHash: true,
        roles: { select: { role: true } },
      },
    });

    return {
      roles: user?.roles.map((r) => r.role) ?? [],
      emailVerified: Boolean(user?.emailVerifiedAt),
      hasPassword: Boolean(user?.passwordHash),
    };
  }

  private async claimUsername(candidate: string): Promise<string | null> {
    const taken = await this.prisma.profile.findUnique({
      where: { username: candidate },
      select: { id: true },
    });

    return taken ? null : candidate;
  }

  /**
   * Replaces the hardcoded email comparison in handle_new_user. Driven by
   * PLATFORM_OWNER_EMAIL so the platform owner is deployment configuration
   * rather than a value baked into a migration.
   */
  private rolesForNewUser(email: string): AppRole[] {
    const ownerEmail = this.config
      .get('PLATFORM_OWNER_EMAIL', { infer: true })
      ?.trim()
      .toLowerCase();

    if (ownerEmail && ownerEmail === email.toLowerCase()) {
      return ['member', 'owner', 'admin'];
    }

    return ['member'];
  }
}
