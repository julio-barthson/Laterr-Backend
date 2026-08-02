-- Access tokens issued before this instant are rejected by JwtStrategy.
--
-- Nullable with no backfill on purpose: null means "no forced cut-off", so
-- adding the column signs nobody out. Only a password change writes to it.
ALTER TABLE "users" ADD COLUMN "sessions_valid_from" TIMESTAMPTZ(6);

-- NOTE: `prisma migrate dev` also proposed, in this same file:
--
--   * CREATE TYPE "ai_usage_kind" / CREATE TABLE "ai_usage" — an AiUsage model
--     added to schema.prisma by other work in progress, which has no migration
--     of its own yet. Deliberately not bundled here; it needs its own.
--   * ALTER TABLE "bookings"/"workspace_invites" ... DROP DEFAULT — the
--     function-valued defaults the init migration sets on purpose. Prisma
--     cannot express them in the schema, so it re-proposes dropping them on
--     every migration. Strip them again if they reappear.
