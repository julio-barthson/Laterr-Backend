import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { EnvironmentVariables } from '../config/env.validation';
import type { AppRole } from '../generated/prisma/enums';
import { MailService } from '../mail/mail.service';
import {
  roleRequestDecidedEmail,
  roleRequestSubmittedEmail,
} from '../mail/templates/notifications';
import { PrismaService } from '../prisma/prisma.service';

/**
 * How many admins a submitted request notifies.
 *
 * A cap rather than a fan-out to everyone: the point is that a human sees the
 * request, and mailing an unbounded set of admins for every request is how a
 * useful notification becomes one people filter away.
 */
const MAX_ADMIN_RECIPIENTS = 10;

@Injectable()
export class RoleRequestMailService {
  private readonly logger = new Logger(RoleRequestMailService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly mail: MailService,
  ) {}

  private get frontendUrl(): string {
    return this.config.get('FRONTEND_URL', { infer: true }).replace(/\/$/, '');
  }

  private dispatch(send: Promise<unknown>, label: string): void {
    void send.catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to dispatch ${label}: ${message}`);
    });
  }

  /** Tells the admins there is something to review. */
  async sendSubmitted(requestId: string): Promise<void> {
    const request = await this.prisma.roleRequest.findUnique({
      where: { id: requestId },
      select: {
        requestedRole: true,
        reason: true,
        user: { select: { email: true } },
      },
    });

    if (!request) return;

    const admins = await this.prisma.userRole.findMany({
      where: { role: 'admin' },
      select: { user: { select: { email: true } } },
      take: MAX_ADMIN_RECIPIENTS,
    });

    // ADMIN_EMAIL_ADDRESS is the fallback rather than an addition: on a
    // deployment with no admin accounts yet, a request would otherwise reach
    // nobody at all and sit pending forever.
    const fallback = this.config.get('ADMIN_EMAIL_ADDRESS', { infer: true });
    const recipients =
      admins.length > 0
        ? admins.map((row) => row.user.email)
        : fallback
          ? [fallback]
          : [];

    if (recipients.length === 0) {
      this.logger.warn(
        `Role request ${requestId} has no admin to notify; set ADMIN_EMAIL_ADDRESS`,
      );
      return;
    }

    const rendered = roleRequestSubmittedEmail({
      requesterEmail: request.user.email,
      requestedRole: request.requestedRole,
      reason: request.reason ?? undefined,
      reviewUrl: `${this.frontendUrl}/admin`,
      supportEmail: this.mail.supportEmail,
    });

    for (const to of recipients) {
      this.dispatch(
        // One message each rather than a shared To: line — admins should not
        // be shown each other's addresses to approve a role.
        this.mail.send({ to, retry: true, ...rendered }),
        'role request notice to admin',
      );
    }
  }

  /** Tells the requester what was decided. */
  async sendDecided(
    userId: string,
    requestedRole: AppRole,
    approved: boolean,
    note: string | null,
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        email: true,
        profile: { select: { displayName: true } },
      },
    });

    if (!user) return;

    this.dispatch(
      this.mail.send({
        to: user.email,
        toName: user.profile?.displayName ?? undefined,
        retry: true,
        ...roleRequestDecidedEmail({
          requestedRole,
          approved,
          note: note ?? undefined,
          appUrl: `${this.frontendUrl}/app`,
          supportEmail: this.mail.supportEmail,
        }),
      }),
      'role request decision to requester',
    );
  }
}
