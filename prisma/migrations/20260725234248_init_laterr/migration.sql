-- pgcrypto provides gen_random_bytes(), used below for cancel/invite token
-- defaults. Supabase enabled this by default; plain Neon does not.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- CreateEnum
CREATE TYPE "app_role" AS ENUM ('admin', 'member', 'executive_staff', 'owner');

-- CreateEnum
CREATE TYPE "persona_type" AS ENUM ('individual', 'creator', 'artist', 'family', 'enterprise');

-- CreateEnum
CREATE TYPE "plan_tier" AS ENUM ('trial', 'individual', 'family', 'business', 'enterprise');

-- CreateEnum
CREATE TYPE "sub_status" AS ENUM ('trialing', 'active', 'past_due', 'canceled', 'incomplete');

-- CreateEnum
CREATE TYPE "schedule_category" AS ENUM ('meeting', 'payment', 'flight', 'sports', 'task');

-- CreateEnum
CREATE TYPE "schedule_status" AS ENUM ('upcoming', 'done', 'cancelled', 'rescheduled');

-- CreateEnum
CREATE TYPE "role_request_status" AS ENUM ('pending', 'approved', 'denied', 'cancelled');

-- CreateEnum
CREATE TYPE "workspace_kind" AS ENUM ('family', 'enterprise');

-- CreateEnum
CREATE TYPE "workspace_role" AS ENUM ('owner', 'admin', 'member');

-- CreateEnum
CREATE TYPE "workspace_invite_status" AS ENUM ('pending', 'accepted', 'revoked', 'expired');

-- CreateEnum
CREATE TYPE "event_location_type" AS ENUM ('google_meet', 'zoom', 'phone', 'in_person', 'custom');

-- CreateEnum
CREATE TYPE "event_kind" AS ENUM ('one_on_one', 'group', 'collective', 'round_robin');

-- CreateEnum
CREATE TYPE "booking_status" AS ENUM ('confirmed', 'cancelled', 'rescheduled', 'no_show', 'completed');

-- CreateEnum
CREATE TYPE "question_type" AS ENUM ('text', 'textarea', 'select', 'checkbox', 'phone');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT,
    "google_id" TEXT,
    "email_verified_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "replaced_by_id" UUID,
    "user_agent" TEXT,
    "ip_address" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "profiles" (
    "id" UUID NOT NULL,
    "username" TEXT,
    "display_name" TEXT,
    "avatar_url" TEXT,
    "persona" "persona_type" NOT NULL DEFAULT 'individual',
    "timezone" TEXT DEFAULT 'UTC',
    "phone" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_roles" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "app_role" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "plan" "plan_tier" NOT NULL DEFAULT 'trial',
    "status" "sub_status" NOT NULL DEFAULT 'trialing',
    "seats" INTEGER NOT NULL DEFAULT 1,
    "stripe_customer_id" TEXT,
    "stripe_sub_id" TEXT,
    "renews_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedules" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "category" "schedule_category" NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6),
    "location" TEXT,
    "meeting_url" TEXT,
    "provider" TEXT,
    "amount" DECIMAL(12,2),
    "currency" TEXT DEFAULT 'USD',
    "recipient" TEXT,
    "flight_no" TEXT,
    "team_name" TEXT,
    "status" "schedule_status" NOT NULL DEFAULT 'upcoming',
    "confidential" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "followups" (
    "id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "message" TEXT NOT NULL,
    "quick_replies" JSONB,
    "user_reply" TEXT,
    "ai_reply" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "followups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_types" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "color" TEXT NOT NULL DEFAULT '#4f6bff',
    "duration_minutes" INTEGER NOT NULL DEFAULT 30,
    "kind" "event_kind" NOT NULL DEFAULT 'one_on_one',
    "location_type" "event_location_type" NOT NULL DEFAULT 'google_meet',
    "location_details" TEXT,
    "buffer_before_min" INTEGER NOT NULL DEFAULT 0,
    "buffer_after_min" INTEGER NOT NULL DEFAULT 0,
    "min_notice_min" INTEGER NOT NULL DEFAULT 60,
    "rolling_days" INTEGER NOT NULL DEFAULT 60,
    "slot_increment_min" INTEGER NOT NULL DEFAULT 15,
    "capacity" INTEGER NOT NULL DEFAULT 1,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_hidden" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "event_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_questions" (
    "id" UUID NOT NULL,
    "event_type_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "qtype" "question_type" NOT NULL DEFAULT 'text',
    "options" JSONB,
    "is_required" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "availability_schedules" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "name" TEXT NOT NULL DEFAULT 'Working hours',
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "is_default" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "availability_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "availability_rules" (
    "id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "weekday" INTEGER NOT NULL,
    "start_min" INTEGER NOT NULL,
    "end_min" INTEGER NOT NULL,

    CONSTRAINT "availability_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "date_overrides" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "the_date" DATE NOT NULL,
    "is_closed" BOOLEAN NOT NULL DEFAULT true,
    "start_min" INTEGER,
    "end_min" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "date_overrides_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bookings" (
    "id" UUID NOT NULL,
    "event_type_id" UUID NOT NULL,
    "host_id" UUID NOT NULL,
    "invitee_name" TEXT NOT NULL,
    "invitee_email" TEXT NOT NULL,
    "invitee_timezone" TEXT NOT NULL DEFAULT 'UTC',
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "status" "booking_status" NOT NULL DEFAULT 'confirmed',
    "location_type" "event_location_type" NOT NULL,
    "location_details" TEXT,
    "meeting_url" TEXT,
    "notes" TEXT,
    "cancel_token" TEXT NOT NULL,
    "reminder_sent_at" TIMESTAMPTZ(6),
    "cancelled_at" TIMESTAMPTZ(6),
    "cancel_reason" TEXT,
    "rescheduled_from_starts_at" TIMESTAMPTZ(6),
    "rescheduled_from_ends_at" TIMESTAMPTZ(6),
    "reschedule_reason" TEXT,
    "rescheduled_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_answers" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "question_id" UUID NOT NULL,
    "answer" TEXT,

    CONSTRAINT "booking_answers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_requests" (
    "id" UUID NOT NULL,
    "host_id" UUID NOT NULL,
    "guest_name" TEXT NOT NULL,
    "guest_email" TEXT NOT NULL,
    "message" TEXT,
    "preferred_at" TIMESTAMPTZ(6) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspaces" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "workspace_kind" NOT NULL DEFAULT 'family',
    "owner_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "workspaces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspace_members" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "workspace_role" NOT NULL DEFAULT 'member',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workspace_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspace_invites" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "invited_email" TEXT NOT NULL,
    "role" "workspace_role" NOT NULL DEFAULT 'member',
    "code" TEXT NOT NULL,
    "status" "workspace_invite_status" NOT NULL DEFAULT 'pending',
    "invited_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "accepted_at" TIMESTAMPTZ(6),

    CONSTRAINT "workspace_invites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_requests" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "requested_role" "app_role" NOT NULL,
    "reason" TEXT,
    "status" "role_request_status" NOT NULL DEFAULT 'pending',
    "decision_note" TEXT,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "role_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "maintenance_mode" BOOLEAN NOT NULL DEFAULT false,
    "maintenance_message" TEXT,
    "broadcast_active" BOOLEAN NOT NULL DEFAULT false,
    "broadcast_title" TEXT,
    "broadcast_body" TEXT,
    "broadcast_variant" TEXT NOT NULL DEFAULT 'info',
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "updated_by" UUID,

    CONSTRAINT "platform_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feature_flags" (
    "key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "updated_by" UUID,

    CONSTRAINT "feature_flags_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "announcements" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "variant" TEXT NOT NULL DEFAULT 'info',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "starts_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ends_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "announcements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "owner_audit_log" (
    "id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "target_user_id" UUID,
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "owner_audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_google_id_key" ON "users"("google_id");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_expires_at_idx" ON "refresh_tokens"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "profiles_username_key" ON "profiles"("username");

-- CreateIndex
CREATE UNIQUE INDEX "user_roles_user_id_role_key" ON "user_roles"("user_id", "role");

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_user_id_key" ON "subscriptions"("user_id");

-- CreateIndex
CREATE INDEX "schedules_user_starts_idx" ON "schedules"("user_id", "starts_at" DESC);

-- CreateIndex
CREATE INDEX "followups_user_id_idx" ON "followups"("user_id");

-- CreateIndex
CREATE INDEX "event_types_owner_idx" ON "event_types"("owner_id");

-- CreateIndex
CREATE INDEX "event_types_slug_idx" ON "event_types"("owner_id", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "event_types_owner_id_slug_key" ON "event_types"("owner_id", "slug");

-- CreateIndex
CREATE INDEX "event_questions_event_idx" ON "event_questions"("event_type_id");

-- CreateIndex
CREATE INDEX "availability_schedules_owner_idx" ON "availability_schedules"("owner_id");

-- CreateIndex
CREATE INDEX "availability_rules_schedule_idx" ON "availability_rules"("schedule_id");

-- CreateIndex
CREATE INDEX "date_overrides_owner_date_idx" ON "date_overrides"("owner_id", "the_date");

-- CreateIndex
CREATE UNIQUE INDEX "date_overrides_owner_id_the_date_key" ON "date_overrides"("owner_id", "the_date");

-- CreateIndex
CREATE UNIQUE INDEX "bookings_cancel_token_key" ON "bookings"("cancel_token");

-- CreateIndex
CREATE INDEX "bookings_host_idx" ON "bookings"("host_id");

-- CreateIndex
CREATE INDEX "bookings_event_starts_idx" ON "bookings"("event_type_id", "starts_at");

-- CreateIndex
CREATE INDEX "bookings_cancel_token_idx" ON "bookings"("cancel_token");

-- CreateIndex
CREATE INDEX "booking_answers_booking_idx" ON "booking_answers"("booking_id");

-- CreateIndex
CREATE INDEX "booking_requests_host_id_idx" ON "booking_requests"("host_id");

-- CreateIndex
CREATE INDEX "workspace_members_user_id_idx" ON "workspace_members"("user_id");

-- CreateIndex
CREATE INDEX "workspace_members_workspace_id_idx" ON "workspace_members"("workspace_id");

-- CreateIndex
CREATE UNIQUE INDEX "workspace_members_workspace_id_user_id_key" ON "workspace_members"("workspace_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "workspace_invites_code_key" ON "workspace_invites"("code");

-- CreateIndex
CREATE INDEX "workspace_invites_workspace_id_idx" ON "workspace_invites"("workspace_id");

-- CreateIndex
CREATE INDEX "workspace_invites_invited_email_idx" ON "workspace_invites"("invited_email");

-- CreateIndex
CREATE INDEX "idx_role_requests_user" ON "role_requests"("user_id");

-- CreateIndex
CREATE INDEX "idx_role_requests_status" ON "role_requests"("status");

-- CreateIndex
CREATE INDEX "owner_audit_log_actor_id_idx" ON "owner_audit_log"("actor_id");

-- CreateIndex
CREATE INDEX "owner_audit_log_created_at_idx" ON "owner_audit_log"("created_at");

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "followups" ADD CONSTRAINT "followups_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "followups" ADD CONSTRAINT "followups_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_types" ADD CONSTRAINT "event_types_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_questions" ADD CONSTRAINT "event_questions_event_type_id_fkey" FOREIGN KEY ("event_type_id") REFERENCES "event_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_questions" ADD CONSTRAINT "event_questions_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "availability_schedules" ADD CONSTRAINT "availability_schedules_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "availability_rules" ADD CONSTRAINT "availability_rules_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "availability_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "availability_rules" ADD CONSTRAINT "availability_rules_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "date_overrides" ADD CONSTRAINT "date_overrides_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_event_type_id_fkey" FOREIGN KEY ("event_type_id") REFERENCES "event_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_answers" ADD CONSTRAINT "booking_answers_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_answers" ADD CONSTRAINT "booking_answers_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "event_questions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_requests" ADD CONSTRAINT "booking_requests_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_invites" ADD CONSTRAINT "workspace_invites_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_invites" ADD CONSTRAINT "workspace_invites_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_requests" ADD CONSTRAINT "role_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_requests" ADD CONSTRAINT "role_requests_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- CHECK constraints and seed data.
--
-- Hand-appended: Prisma's schema language cannot express CHECK constraints, and
-- these carry over from the Supabase migrations. They are mirrored in DTO
-- validation, but kept at the database level too — with RLS gone, these are the
-- only invariants Postgres still enforces on its own.
-- ---------------------------------------------------------------------------

-- event_types
ALTER TABLE "event_types"
  ADD CONSTRAINT "event_types_duration_check" CHECK ("duration_minutes" > 0 AND "duration_minutes" <= 24 * 60),
  ADD CONSTRAINT "event_types_buffer_before_check" CHECK ("buffer_before_min" >= 0),
  ADD CONSTRAINT "event_types_buffer_after_check" CHECK ("buffer_after_min" >= 0),
  ADD CONSTRAINT "event_types_min_notice_check" CHECK ("min_notice_min" >= 0),
  ADD CONSTRAINT "event_types_rolling_days_check" CHECK ("rolling_days" > 0 AND "rolling_days" <= 365),
  ADD CONSTRAINT "event_types_slot_increment_check" CHECK ("slot_increment_min" > 0),
  ADD CONSTRAINT "event_types_capacity_check" CHECK ("capacity" > 0);

-- availability_rules: 0=Sunday..6=Saturday, minutes from local midnight.
ALTER TABLE "availability_rules"
  ADD CONSTRAINT "availability_rules_weekday_check" CHECK ("weekday" BETWEEN 0 AND 6),
  ADD CONSTRAINT "availability_rules_start_min_check" CHECK ("start_min" BETWEEN 0 AND 1440),
  ADD CONSTRAINT "availability_rules_end_min_check" CHECK ("end_min" BETWEEN 0 AND 1440),
  ADD CONSTRAINT "availability_rules_order_check" CHECK ("end_min" > "start_min");

-- date_overrides: both bounds are nullable (a fully closed day sets neither).
ALTER TABLE "date_overrides"
  ADD CONSTRAINT "date_overrides_start_min_check" CHECK ("start_min" IS NULL OR "start_min" BETWEEN 0 AND 1440),
  ADD CONSTRAINT "date_overrides_end_min_check" CHECK ("end_min" IS NULL OR "end_min" BETWEEN 0 AND 1440);

-- bookings
ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_time_order_check" CHECK ("ends_at" > "starts_at");

-- workspaces
ALTER TABLE "workspaces"
  ADD CONSTRAINT "workspaces_name_length_check" CHECK (char_length("name") BETWEEN 1 AND 120);

-- workspace_invites
ALTER TABLE "workspace_invites"
  ADD CONSTRAINT "workspace_invites_email_check" CHECK ("invited_email" ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$');

-- booking_requests: matches the validation the anon INSERT policy performed.
ALTER TABLE "booking_requests"
  ADD CONSTRAINT "booking_requests_guest_name_check" CHECK (char_length("guest_name") BETWEEN 1 AND 120),
  ADD CONSTRAINT "booking_requests_guest_email_check" CHECK (char_length("guest_email") BETWEEN 3 AND 200 AND "guest_email" LIKE '%@%');

-- platform_settings is a singleton.
ALTER TABLE "platform_settings"
  ADD CONSTRAINT "platform_settings_singleton" CHECK ("id" = 1);

INSERT INTO "platform_settings" ("id", "updated_at") VALUES (1, now())
  ON CONFLICT ("id") DO NOTHING;

-- Server-side defaults for values the original generated in Postgres, so a
-- direct INSERT that bypasses the service layer still gets a usable row.
ALTER TABLE "bookings"
  ALTER COLUMN "cancel_token" SET DEFAULT encode(gen_random_bytes(18), 'hex');

ALTER TABLE "workspace_invites"
  ALTER COLUMN "code" SET DEFAULT encode(gen_random_bytes(12), 'hex'),
  ALTER COLUMN "expires_at" SET DEFAULT (now() + interval '14 days');
