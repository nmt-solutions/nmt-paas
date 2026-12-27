CREATE TABLE "RenewalIntents" (
	"quoteId" uuid PRIMARY KEY,
	"ownerId" text NOT NULL,
	"startsOn" date NOT NULL,
	"subscriptionId" text UNIQUE,
	"state" text NOT NULL,
	"requestedAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"checkAt" timestamp with time zone DEFAULT clock_timestamp() + interval '30 seconds',
	"revision" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "one_renewal_per_period" UNIQUE("ownerId","startsOn"),
	CONSTRAINT "renewal_boundary" CHECK (extract(day from "startsOn") = 1),
	CONSTRAINT "renewal_state" CHECK ("state" in ('unknown','pending','authorized','cancelled','review')),
	CONSTRAINT "subscription_binding" CHECK ("state" in ('unknown','review') or "subscriptionId" is not null)
);
--> statement-breakpoint
ALTER TABLE "PaymentInbox" ADD COLUMN "subscriptionId" text;--> statement-breakpoint
ALTER TABLE "PaymentInbox" ALTER COLUMN "paymentId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "PaymentInbox" ALTER COLUMN "amount" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "subscription_events" ON "PaymentInbox" ("subscriptionId","checkedAt");--> statement-breakpoint
CREATE INDEX "renewal_recovery" ON "RenewalIntents" ("checkAt");--> statement-breakpoint
ALTER TABLE "RenewalIntents" ADD CONSTRAINT "RenewalIntents_quoteId_PaymentOrders_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "PaymentOrders"("quoteId");--> statement-breakpoint
ALTER TABLE "RenewalIntents" ADD CONSTRAINT "RenewalIntents_ownerId_UserAccounts_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "UserAccounts"("ownerId");--> statement-breakpoint
ALTER TABLE "PaymentInbox" ADD CONSTRAINT "payment_or_subscription" CHECK (
      ("subscriptionId" is null and "paymentId" is not null and "amount" is not null)
      or ("subscriptionId" is not null and "paymentId" is null and "amount" is null and "orderId" is null)
    );