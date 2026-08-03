import { Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';

import {
  isMailjetConfigured,
  type EnvironmentVariables,
} from '../config/env.validation';
import { AccountMailService } from './account-mail.service';
import { MailService } from './mail.service';
import { UnsubscribeController } from './unsubscribe.controller';
import { UnsubscribeService } from './unsubscribe.service';

/**
 * Transactional email.
 *
 * Unlike GoogleStrategy, MailService is always provided: it has no constructor
 * that can fail on missing credentials, and callers need something to call
 * either way. The unconfigured case degrades inside `send()` — the message is
 * logged rather than delivered — so password reset stays usable in local
 * development with no Mailjet account.
 */
@Module({
  imports: [ConfigModule],
  controllers: [UnsubscribeController],
  providers: [MailService, UnsubscribeService, AccountMailService],
  exports: [MailService, UnsubscribeService, AccountMailService],
})
export class MailModule {
  constructor(config: ConfigService<EnvironmentVariables, true>) {
    const configured = isMailjetConfigured({
      MAILJET_API_PUBLIC_KEY: config.get('MAILJET_API_PUBLIC_KEY', {
        infer: true,
      }),
      MAILJET_API_PRIVATE_KEY: config.get('MAILJET_API_PRIVATE_KEY', {
        infer: true,
      }),
      SENDER_EMAIL_ADDRESS: config.get('SENDER_EMAIL_ADDRESS', { infer: true }),
    });

    if (!configured) {
      Logger.warn(
        'Mailjet is not configured — password reset and verification emails ' +
          'will be logged to the console instead of sent. Set ' +
          'MAILJET_API_PUBLIC_KEY, MAILJET_API_PRIVATE_KEY and ' +
          'SENDER_EMAIL_ADDRESS to enable delivery.',
        'MailModule',
      );
    }
  }
}
