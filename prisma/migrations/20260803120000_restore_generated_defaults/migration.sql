-- Restores three column defaults that went missing from the database.
--
-- The init migration sets them deliberately, at its very end, with the comment
-- "Server-side defaults for values the original generated in Postgres, so a
-- direct INSERT that bypasses the service layer still gets a usable row."
--
-- No migration file ever dropped them: `20260801201432_add_ai_usage` failed
-- partway through (it aborted on `CREATE TYPE ai_usage_kind` already existing)
-- after its generated `DROP DEFAULT` statements had already run. The failure
-- was later resolved as applied, so the drop was never recorded anywhere and
-- the schema silently diverged from its own history.
--
-- The practical effect was small — every service generates these values
-- explicitly — but the divergence made `prisma migrate dev` demand a full
-- database reset, because the schema Prisma replays from the migration files no
-- longer matched the live one.
--
-- Prisma cannot express a function-valued default, so it re-proposes dropping
-- these on every single migration. They must be stripped from each generated
-- migration by hand. That is why this happened, and it will happen again.

ALTER TABLE "bookings"
  ALTER COLUMN "cancel_token" SET DEFAULT encode(gen_random_bytes(18), 'hex');

ALTER TABLE "workspace_invites"
  ALTER COLUMN "code" SET DEFAULT encode(gen_random_bytes(12), 'hex'),
  ALTER COLUMN "expires_at" SET DEFAULT (now() + interval '14 days');
