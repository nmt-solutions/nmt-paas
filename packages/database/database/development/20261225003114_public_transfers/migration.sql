CREATE TABLE "PublicTransfers" (
	"ownerId" text,
	"monthStart" date,
	"serviceId" uuid,
	"environmentId" uuid,
	"bytes" bigint NOT NULL,
	"releasedAt" timestamp with time zone NOT NULL,
	CONSTRAINT "PublicTransfers_pkey" PRIMARY KEY("ownerId","monthStart","serviceId","environmentId"),
	CONSTRAINT "positive_transfer" CHECK ("bytes" > 0)
);
--> statement-breakpoint
ALTER TABLE "PublicTransfers" ADD CONSTRAINT "PublicTransfers_ownerId_UserAccounts_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "UserAccounts"("ownerId");