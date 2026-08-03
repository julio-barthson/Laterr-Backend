import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { EnvironmentVariables } from '../config/env.validation';
import { MailService } from './mail.service';
import {
  accountDeletedEmail,
  googleLinkedEmail,
  newSignInEmail,
  sessionsEndedEmail,
} from './templates/account';

/**
 * Account and security notices.
 *
 * Takes addresses rather than user ids on purpose: two of these describe an
 * account that is being deleted, so there may be no row left to look up by the
 * time the message is built.
 */
@Injectable()
export class AccountMailService {
  private readonly logger = new Logger(AccountMailService.name);

  constructor(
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

  sendAccountDeleted(email: string): void {
    this.dispatch(
      this.mail.send({
        to: email,
        retry: true,
        ...accountDeletedEmail({ email, supportEmail: this.mail.supportEmail }),
      }),
      'account deleted notice',
    );
  }

  sendSessionsEnded(email: string): void {
    this.dispatch(
      this.mail.send({
        to: email,
        retry: true,
        ...sessionsEndedEmail({
          signInUrl: `${this.frontendUrl}/auth`,
          supportEmail: this.mail.supportEmail,
        }),
      }),
      'forced sign-out notice',
    );
  }

  sendNewSignIn(
    email: string,
    device: string,
    ipAddress: string | undefined,
    at: Date,
  ): void {
    this.dispatch(
      this.mail.send({
        to: email,
        retry: true,
        ...newSignInEmail({
          device,
          ipAddress,
          at,
          secureAccountUrl: `${this.frontendUrl}/settings`,
          supportEmail: this.mail.supportEmail,
        }),
      }),
      'new device sign-in notice',
    );
  }

  sendGoogleLinked(email: string, googleEmail: string): void {
    this.dispatch(
      this.mail.send({
        to: email,
        retry: true,
        ...googleLinkedEmail({
          googleEmail,
          secureAccountUrl: `${this.frontendUrl}/settings`,
          supportEmail: this.mail.supportEmail,
        }),
      }),
      'google linked notice',
    );
  }
}
