-- External calendar connections, for read-only conflict detection.
--
-- Additive: one new enum and one new table. Nothing existing is altered, so a
-- deployment that never connects a calendar behaves exactly as before.

-- CreateEnum
CREATE TYPE "calendar_provider" AS ENUM ('google', 'microsoft', 'caldav');

-- CreateTable
CREATE TABLE "calendar_connections" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "provider" "calendar_provider" NOT NULL,
    "account_email" TEXT NOT NULL,
    "access_token" TEXT NOT NULL,
    "refresh_token" TEXT,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "calendar_ids" JSONB,
    "last_synced_at" TIMESTAMPTZ(6),
    "sync_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "calendar_connections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "calendar_connections_user_id_idx" ON "calendar_connections"("user_id");

-- Reconnecting the same account updates the row rather than duplicating it.
CREATE UNIQUE INDEX "calendar_connections_user_id_provider_account_email_key"
    ON "calendar_connections"("user_id", "provider", "account_email");

-- AddForeignKey
ALTER TABLE "calendar_connections" ADD CONSTRAINT "calendar_connections_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
