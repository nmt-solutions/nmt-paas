CREATE TABLE "RenewalCharges" (
	"paymentId" text PRIMARY KEY,
	"subscriptionId" text NOT NULL,
	"orderId" text NOT NULL,
	"merchantId" text NOT NULL,
	"mode" text NOT NULL,
	"amount" bigint NOT NULL,
	"period" date,
	"state" text DEFAULT 'checking' NOT NULL,
	"refundKey" uuid DEFAULT gen_random_uuid() NOT NULL UNIQUE,
	"refundId" text UNIQUE,
	"checkAt" timestamp with time zone DEFAULT clock_timestamp(),
	"revision" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "renewal_charge_state" CHECK ("state" in ('checking','waiting','captured','refunding','refunded','review')),
	CONSTRAINT "renewal_capture_period" CHECK ("state" in ('checking','review') or "period" is not null)
);
--> statement-breakpoint
ALTER TABLE "RenewalIntents" DROP CONSTRAINT "one_renewal_per_period";--> statement-breakpoint
ALTER TABLE "RenewalIntents" ADD COLUMN "replacedBy" uuid;--> statement-breakpoint
ALTER TABLE "RenewalIntents" ADD COLUMN "cancelRequestedAt" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "RenewalIntents" ADD CONSTRAINT "one_replaced_renewal" UNIQUE("replacedBy");--> statement-breakpoint
CREATE INDEX "renewal_charge_recovery" ON "RenewalCharges" ("checkAt");--> statement-breakpoint
CREATE INDEX "subscription_charges" ON "RenewalCharges" ("subscriptionId","period");--> statement-breakpoint
CREATE UNIQUE INDEX "one_subscription_capture" ON "RenewalCharges" ("subscriptionId","period") WHERE "state" = 'captured';--> statement-breakpoint
CREATE UNIQUE INDEX "one_intended_renewal" ON "RenewalIntents" ("ownerId","startsOn") WHERE "replacedBy" is null;--> statement-breakpoint
ALTER TABLE "RenewalIntents" ADD CONSTRAINT "RenewalIntents_replacedBy_PaymentOrders_quoteId_fkey" FOREIGN KEY ("replacedBy") REFERENCES "PaymentOrders"("quoteId");--> statement-breakpoint
ALTER TABLE "RenewalIntents" DROP CONSTRAINT "renewal_state", ADD CONSTRAINT "renewal_state" CHECK ("state" in ('replacing','unknown','pending','authorized','cancelled','review'));--> statement-breakpoint
ALTER TABLE "RenewalIntents" DROP CONSTRAINT "subscription_binding", ADD CONSTRAINT "subscription_binding" CHECK ("state" in ('replacing','unknown','review') or "subscriptionId" is not null);