-- CreateEnum
CREATE TYPE "ai_usage_kind" AS ENUM ('chat', 'parse_schedule', 'draft_followup', 'followup_reply');

-- NOTE: `prisma migrate dev` also proposed dropping the raw-SQL column defaults
-- on bookings.cancel_token and workspace_invites.code / expires_at. Those were
-- added deliberately at the end of the init migration and cannot be expressed in
-- schema.prisma, so Prisma reads them as drift and will keep re-proposing the
-- drop on every future migration. They were removed from this file: the app
-- supplies all three values itself (see workspaces.service.ts:209), so the
-- defaults are unused either way, but retiring them is a separate decision and
-- does not belong in a migration whose job is to add one table.

-- CreateTable
CREATE TABLE "ai_usage" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" "ai_usage_kind" NOT NULL,
    "model" TEXT NOT NULL,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cache_write_5m_tokens" INTEGER NOT NULL DEFAULT 0,
    "cache_write_1h_tokens" INTEGER NOT NULL DEFAULT 0,
    "cache_read_tokens" INTEGER NOT NULL DEFAULT 0,
    "web_search_requests" INTEGER NOT NULL DEFAULT 0,
    "cost_micros" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_usage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_usage_user_created_idx" ON "ai_usage"("user_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
