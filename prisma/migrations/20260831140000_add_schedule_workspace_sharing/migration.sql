-- Opt-in sharing of a schedule into a workspace.
--
-- Nullable, with no default and no backfill: null means private, so every
-- existing row keeps exactly the visibility it has today. Sharing only ever
-- happens by an explicit act.
--
-- Written by hand rather than generated. `prisma migrate dev` in this repo
-- re-proposes DROP DEFAULT for bookings.cancel_token,
-- workspace_invites.code and workspace_invites.expires_at every time — raw-SQL
-- defaults the schema cannot express, restored deliberately in
-- 20260803120000_restore_generated_defaults. They do not belong here.

ALTER TABLE "schedules" ADD COLUMN "workspace_id" UUID;

-- SetNull, not Cascade. Deleting a workspace un-shares its schedules; it must
-- never delete work belonging to the people who made it.
ALTER TABLE "schedules"
  ADD CONSTRAINT "schedules_workspace_id_fkey"
  FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- Serves the shared-schedule read: every row shared into a given workspace,
-- in the order the list renders them.
CREATE INDEX "schedules_workspace_starts_idx"
  ON "schedules"("workspace_id", "starts_at" DESC);
