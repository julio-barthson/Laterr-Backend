-- Self-serve billing: Stripe and Paystack.

-- CreateEnum
CREATE TYPE "billing_provider" AS ENUM ('stripe', 'paystack');

-- Rename rather than duplicate. Both columns were added for a Stripe
-- integration that was never built and are empty in every row; a user may now
-- be on either processor, so the names stop being Stripe-specific.
ALTER TABLE "subscriptions" RENAME COLUMN "stripe_customer_id" TO "provider_customer_id";
ALTER TABLE "subscriptions" RENAME COLUMN "stripe_sub_id" TO "provider_subscription_id";

ALTER TABLE "subscriptions" ADD COLUMN "provider" "billing_provider";
ALTER TABLE "subscriptions" ADD COLUMN "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false;

-- Delivery is at-least-once on both processors, so the unique constraint below
-- is what stops a retried charge extending a subscription twice.
CREATE TABLE "webhook_events" (
    "id" UUID NOT NULL,
    "provider" "billing_provider" NOT NULL,
    "external_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "processed_at" TIMESTAMPTZ(6),
    "error" TEXT,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "webhook_events_provider_external_id_key" ON "webhook_events"("provider", "external_id");
CREATE INDEX "webhook_events_received_at_idx" ON "webhook_events"("received_at");
