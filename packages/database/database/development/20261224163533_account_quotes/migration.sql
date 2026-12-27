CREATE TABLE "AccountQuotes" (
	"quoteId" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"sequence" bigint GENERATED ALWAYS AS IDENTITY (sequence name "AccountQuotes_sequence_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ownerId" text NOT NULL,
	"monthStart" date NOT NULL,
	"offerKey" text NOT NULL,
	"issuedAt" timestamp with time zone NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"providerPlanId" text,
	"terms" jsonb NOT NULL,
	CONSTRAINT "quote_period" CHECK (
      date_trunc('month', "issuedAt" at time zone 'UTC')::date = "monthStart"
      and "expiresAt" = least(
        "issuedAt" + interval '900 seconds',
        ("monthStart" + interval '1 month') at time zone 'UTC'
      ))
);
--> statement-breakpoint
CREATE INDEX "latest_account_quote" ON "AccountQuotes" ("ownerId","sequence");--> statement-breakpoint
ALTER TABLE "AccountQuotes" ADD CONSTRAINT "AccountQuotes_YxGR82ER3kNk_fkey" FOREIGN KEY ("ownerId","monthStart") REFERENCES "MonthlyComputeGrants"("ownerId","monthStart");