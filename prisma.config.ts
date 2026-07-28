// The Prisma 7 CLI no longer reads .env on its own. Nest loads it at runtime via
// ConfigModule, but migrations run outside Nest.
import 'dotenv/config';

import { defineConfig, env } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // Migrations run over the direct (unpooled) Neon connection — PgBouncer
    // can't hold the advisory locks Prisma Migrate needs. The app itself
    // connects through the pooled URL via the Neon adapter in PrismaService.
    url: env('DATABASE_URL_UNPOOLED'),
  },
});
