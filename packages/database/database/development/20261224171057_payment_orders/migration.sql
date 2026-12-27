CREATE TABLE "PaymentInbox" (
	"merchantId" text,
	"mode" text,
	"eventId" text,
	"digest" text NOT NULL,
	"event" text NOT NULL,
	"paymentId" text NOT NULL,
	"orderId" text,
	"amount" bigint NOT NULL,
	"eventTime" timestamp with time zone NOT NULL,
	"receivedAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"checkedAt" timestamp with time zone,
	CONSTRAINT "PaymentInbox_pkey" PRIMARY KEY("merchantId","mode","eventId")
);
--> statement-breakpoint
CREATE TABLE "PaymentOrders" (
	"quoteId" uuid PRIMARY KEY,
	"merchantId" text NOT NULL,
	"mode" text NOT NULL,
	"orderId" text UNIQUE,
	"state" text NOT NULL,
	"paymentId" text UNIQUE,
	"checkAt" timestamp with time zone DEFAULT clock_timestamp() + interval '30 seconds',
	"grantedAt" timestamp with time zone,
	"createdAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "order_mode" CHECK ("mode" in ('test','live')),
	CONSTRAINT "order_state" CHECK ("state" in ('unknown','pending','failed','authorized','expired','review','granted','refunded','disputed')),
	CONSTRAINT "order_binding" CHECK ("state" in ('unknown','review') or "orderId" is not null),
	CONSTRAINT "granted_payment" CHECK ("state" <> 'granted' or "grantedAt" is not null),
	CONSTRAINT "confirmed_grant" CHECK ("grantedAt" is null or ("orderId" is not null and "paymentId" is not null))
);
--> statement-breakpoint
ALTER TABLE "UserAccounts" ADD COLUMN "planExpiresOn" date;--> statement-breakpoint
CREATE INDEX "payment_notifications" ON "PaymentInbox" ("paymentId","checkedAt");--> statement-breakpoint
CREATE INDEX "payment_events" ON "PaymentInbox" ("orderId","checkedAt");--> statement-breakpoint
CREATE INDEX "payment_recovery" ON "PaymentOrders" ("checkAt");--> statement-breakpoint
ALTER TABLE "PaymentOrders" ADD CONSTRAINT "PaymentOrders_quoteId_AccountQuotes_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "AccountQuotes"("quoteId");