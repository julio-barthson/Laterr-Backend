-- Google Meet link provisioning.
--
-- Additive and nullable throughout. Existing bookings keep whatever meeting_url
-- they already had; a null external_event_id simply means Laterr did not create
-- the conference, which is true of every booking made before now.

-- Which Google Calendar event carries the conference, and on which connection.
-- Both are needed so a host with two connected accounts still patches the right
-- calendar when an invitee reschedules or cancels.
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "external_event_id" TEXT;
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "external_connection_id" UUID;

-- Scopes Google actually granted. Connections made before Meet links existed
-- hold only calendar.readonly; without recording this, writing to them would
-- surface as a 403 at booking time instead of a "reconnect" prompt in settings.
ALTER TABLE "calendar_connections" ADD COLUMN IF NOT EXISTS "scopes" JSONB;
