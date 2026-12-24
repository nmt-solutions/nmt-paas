CREATE TABLE "ApiReviewEmailOutbox" (
	"ownerId" text,
	"requestId" uuid,
	"transition" text,
	"releaseId" uuid NOT NULL,
	"heldReleaseIds" uuid[] NOT NULL,
	"createdAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "ApiReviewEmailOutbox_pkey" PRIMARY KEY("ownerId","requestId","transition"),
	CONSTRAINT "api_review_transition" CHECK ("transition" in ('cutover', 'rollback') and cardinality("heldReleaseIds") > 0)
);
--> statement-breakpoint
ALTER TABLE "ProjectServices" ADD COLUMN "jobApi" jsonb;--> statement-breakpoint
ALTER TABLE "ApiReviewEmailOutbox" ADD CONSTRAINT "ApiReviewEmailOutbox_CXpPZzgTS8V5_fkey" FOREIGN KEY ("ownerId","requestId") REFERENCES "ResourceStarts"("ownerId","requestId") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ProjectServices" ADD CONSTRAINT "only_jobs_have_api_dependencies" CHECK ("kind" = 'job' OR "jobApi" IS NULL);