-- Claim marker for the post-event AI check-in sweep.
--
-- Purely additive: a nullable column plus the index the sweep's candidate query
-- reads. Existing rows default to NULL, meaning "not yet greeted", and the
-- sweep's age floor (FOLLOWUP_MAX_AGE_MINUTES) stops that from producing a
-- backlog of stale check-ins on first run.
--
-- Written with IF NOT EXISTS because the development database already carried
-- both objects by the time this migration was recorded — see the note on
-- 20260801201432_add_ai_usage, which applied successfully but failed to write
-- its own completion row and left the history out of step with the database.
-- On a fresh database these behave exactly as a plain ADD COLUMN / CREATE INDEX.

ALTER TABLE "schedules" ADD COLUMN IF NOT EXISTS "followup_sent_at" TIMESTAMPTZ(6);

CREATE INDEX IF NOT EXISTS "schedules_followup_sweep_idx" ON "schedules"("followup_sent_at", "ends_at");
