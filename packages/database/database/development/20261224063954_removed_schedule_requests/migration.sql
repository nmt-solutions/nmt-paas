CREATE TABLE "RemovedScheduleRequests" (
	"ownerId" text,
	"requestId" uuid,
	CONSTRAINT "RemovedScheduleRequests_pkey" PRIMARY KEY("ownerId","requestId")
);
--> statement-breakpoint
ALTER TABLE "RemovedScheduleRequests" ADD CONSTRAINT "RemovedScheduleRequests_ownerId_UserAccounts_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "UserAccounts"("ownerId") ON DELETE CASCADE;