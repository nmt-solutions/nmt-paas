ALTER TABLE "RenewalIntents" DROP CONSTRAINT "RenewalIntents_replacedBy_PaymentOrders_quoteId_fkey";--> statement-breakpoint
ALTER TABLE "RenewalIntents" ADD COLUMN "id" uuid;--> statement-breakpoint
ALTER TABLE "RenewalIntents" ADD COLUMN "changeKey" text;--> statement-breakpoint
ALTER TABLE "RenewalIntents" ADD COLUMN "nextPlan" text;--> statement-breakpoint
ALTER TABLE "RenewalIntents" ADD COLUMN "downgrade" jsonb;--> statement-breakpoint
-- Preserve the binding of every subscription already sent to the provider.
UPDATE "RenewalIntents" SET "id" = "quoteId";--> statement-breakpoint
ALTER TABLE "RenewalIntents" DROP CONSTRAINT "RenewalIntents_pkey";--> statement-breakpoint
ALTER TABLE "RenewalIntents" ADD PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "RenewalIntents" ADD CONSTRAINT "RenewalIntents_replacedBy_RenewalIntents_id_fkey" FOREIGN KEY ("replacedBy") REFERENCES "RenewalIntents"("id") DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "RenewalIntents" ADD CONSTRAINT "scheduled_change" CHECK (("changeKey" is null and "nextPlan" is null and "id" = "quoteId") or
       ("changeKey" is not null and "nextPlan" in ('Free','Starter') and "nextPlan" is not null and "id" <> "quoteId"));--> statement-breakpoint
ALTER TABLE "RenewalIntents" DROP CONSTRAINT "renewal_state", ADD CONSTRAINT "renewal_state" CHECK ("state" in ('replacing','ready','unknown','pending','authorized','cancelled','review'));--> statement-breakpoint
ALTER TABLE "RenewalIntents" DROP CONSTRAINT "subscription_binding", ADD CONSTRAINT "subscription_binding" CHECK ("state" in ('replacing','ready','unknown','review') or "subscriptionId" is not null or ("nextPlan" is not distinct from 'Free' and "state"='cancelled'));