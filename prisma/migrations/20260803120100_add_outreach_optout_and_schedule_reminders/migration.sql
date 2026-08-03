-- Opt-out from unprompted outreach: post-event check-ins and personal schedule
-- reminders. Defaults to false so existing users keep receiving what they
-- already expect; it never suppresses transactional mail.
ALTER TABLE "profiles"
  ADD COLUMN "outreach_opt_out" BOOLEAN NOT NULL DEFAULT false;

-- Claim marker for the pre-event schedule reminder sweep, mirroring
-- bookings.reminder_sent_at. Separate from followup_sent_at because the two
-- fire either side of the event and one column cannot record two sends.
ALTER TABLE "schedules"
  ADD COLUMN "reminder_sent_at" TIMESTAMPTZ(6);

CREATE INDEX "schedules_reminder_sweep_idx"
  ON "schedules"("reminder_sent_at", "starts_at");

-- Written by hand rather than by `prisma migrate dev`, which cannot run here:
-- it replays the migration history into a shadow database and would re-propose
-- dropping the function-valued defaults restored in the previous migration.
