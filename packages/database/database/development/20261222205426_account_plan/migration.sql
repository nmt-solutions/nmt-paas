CREATE TABLE "MonthlyComputeGrants" (
	"ownerId" text,
	"monthStart" date,
	"catalogVersion" text NOT NULL,
	"includedMilliCuMs" bigint NOT NULL,
	"usedMilliCuMs" bigint DEFAULT 0 NOT NULL,
	"grantedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "MonthlyComputeGrants_pkey" PRIMARY KEY("ownerId","monthStart"),
	CONSTRAINT "month_start" CHECK (extract(day from "monthStart") = 1),
	CONSTRAINT "positive_grant" CHECK ("includedMilliCuMs" > 0),
	CONSTRAINT "nonnegative_usage" CHECK ("usedMilliCuMs" >= 0)
);
--> statement-breakpoint
CREATE TABLE "UserAccounts" (
	"ownerId" text PRIMARY KEY,
	"plan" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "known_plan" CHECK ("plan" = 'Free')
);
--> statement-breakpoint
ALTER TABLE "MonthlyComputeGrants" ADD CONSTRAINT "MonthlyComputeGrants_ownerId_UserAccounts_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "UserAccounts"("ownerId");