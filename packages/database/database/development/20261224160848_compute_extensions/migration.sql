CREATE TABLE "ComputeExtensions" (
	"purchaseId" uuid PRIMARY KEY,
	"ownerId" text NOT NULL,
	"monthStart" date NOT NULL,
	"catalogVersion" text NOT NULL,
	"grantedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"carryForwardMonths" integer NOT NULL,
	"expiresOn" date NOT NULL,
	"grantedMilliCuMs" bigint NOT NULL,
	"spentMilliCuMs" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "extension_balance" CHECK ("grantedMilliCuMs" > 0 and "spentMilliCuMs" between 0 and "grantedMilliCuMs"),
	CONSTRAINT "extension_term" CHECK ("carryForwardMonths" >= 0 and "expiresOn" = "monthStart" + make_interval(months => "carryForwardMonths" + 1))
);
--> statement-breakpoint
ALTER TABLE "MonthlyComputeGrants" ADD COLUMN "purchasedUsedMilliCuMs" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "extension_expiry" ON "ComputeExtensions" ("ownerId","expiresOn");--> statement-breakpoint
ALTER TABLE "ComputeExtensions" ADD CONSTRAINT "ComputeExtensions_NaFskp2vRhn3_fkey" FOREIGN KEY ("ownerId","monthStart") REFERENCES "MonthlyComputeGrants"("ownerId","monthStart");--> statement-breakpoint
ALTER TABLE "MonthlyComputeGrants" ADD CONSTRAINT "purchased_usage" CHECK ("purchasedUsedMilliCuMs" between 0 and "usedMilliCuMs");
--> statement-breakpoint
-- An increase to included compute is a restoration only when no purchase
-- was funding the owner. Otherwise the current schedule minute stays due.
CREATE OR REPLACE FUNCTION "markAllowanceRestored"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "ComputeExtensions" e
    WHERE e."ownerId" = OLD."ownerId"
      AND e."monthStart" <= OLD."monthStart"
      AND e."expiresOn" > OLD."monthStart"
      AND e."spentMilliCuMs" < e."grantedMilliCuMs"
  ) THEN
    NEW."restoredAt" := "scheduleTime"();
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER "markAllowanceRestored"
  BEFORE UPDATE OF "includedMilliCuMs", "usedMilliCuMs", "purchasedUsedMilliCuMs"
  ON "MonthlyComputeGrants" FOR EACH ROW
  WHEN (
    OLD."usedMilliCuMs" - OLD."purchasedUsedMilliCuMs" >= OLD."includedMilliCuMs"
    AND NEW."usedMilliCuMs" - NEW."purchasedUsedMilliCuMs" < NEW."includedMilliCuMs"
  )
  EXECUTE FUNCTION "markAllowanceRestored"();
