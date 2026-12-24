CREATE TABLE "JobReviewEmailOutbox" (
	"ownerId" text,
	"releaseId" uuid,
	"heldReleaseIds" uuid[] NOT NULL,
	"createdAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "JobReviewEmailOutbox_pkey" PRIMARY KEY("ownerId","releaseId"),
	CONSTRAINT "job_review_older_releases" CHECK (cardinality("heldReleaseIds") > 0 and "releaseId" <> all("heldReleaseIds"))
);
--> statement-breakpoint
ALTER TABLE "JobReviewEmailOutbox" ADD CONSTRAINT "JobReviewEmailOutbox_nUqUerxeYdm2_fkey" FOREIGN KEY ("ownerId","releaseId") REFERENCES "JobReleases"("ownerId","releaseId") ON DELETE CASCADE;