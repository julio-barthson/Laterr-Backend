import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaNeon } from '@prisma/adapter-neon';

import { PrismaClient } from '../generated/prisma/client';
import type { EnvironmentVariables } from '../config/env.validation';

/**
 * Prisma 7 has no Rust query engine — it talks to Postgres through a driver
 * adapter. We connect over the pooled Neon URL; migrations use the direct URL
 * (see prisma.config.ts).
 *
 * IMPORTANT: with Supabase's Row Level Security gone, this client runs with
 * full table access. Nothing in the database will stop a query that forgets to
 * scope by the acting user. Prefer the repositories in each feature module over
 * injecting PrismaService directly into a controller.
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    const connectionString = config.get('DATABASE_URL', { infer: true });

    super({
      adapter: new PrismaNeon({ connectionString }),
      // Prisma's 5s default interactive-transaction budget is unrealistic
      // against serverless Postgres: every statement is a network round trip,
      // and a cold Neon compute adds a wake penalty on top. Registration —
      // four nested writes in one transaction — measured 7.7s cold and failed
      // with "a commit cannot be executed on an expired transaction",
      // intermittently 500ing signup.
      transactionOptions: {
        maxWait: 10_000,
        timeout: 20_000,
      },
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Connected to Postgres via the Neon adapter');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
