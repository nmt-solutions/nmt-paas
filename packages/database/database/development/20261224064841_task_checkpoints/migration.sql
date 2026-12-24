CREATE TABLE "TaskCheckpoints" (
	"ownerId" text,
	"runId" uuid,
	"number" integer,
	"executionId" uuid NOT NULL,
	"generation" integer NOT NULL,
	"resumeAt" timestamp with time zone NOT NULL,
	"progress" text NOT NULL,
	CONSTRAINT "TaskCheckpoints_pkey" PRIMARY KEY("ownerId","runId","number"),
	CONSTRAINT "task_checkpoint_size" CHECK (octet_length("progress") between 1 and 1000000)
);
--> statement-breakpoint
ALTER TABLE "TaskRuns" ADD COLUMN "waitLimit" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "TaskCheckpoints" ADD CONSTRAINT "TaskCheckpoints_IEvqOLBXRLUI_fkey" FOREIGN KEY ("ownerId","runId","number") REFERENCES "TaskAttempts"("ownerId","runId","number") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "TaskRuns" ADD CONSTRAINT "task_wait_limit" CHECK ("waitLimit" between 0 and 10000);--> statement-breakpoint
ALTER TABLE "TaskAttempts" DROP CONSTRAINT "task_attempt_number", ADD CONSTRAINT "task_attempt_number" CHECK ("number" between 1 and 10011);--> statement-breakpoint
ALTER TABLE "TaskAttempts" DROP CONSTRAINT "task_attempt_outcome", ADD CONSTRAINT "task_attempt_outcome" CHECK (
      ("finishedAt" is null and "outcome" is null and "decision" is null and "retryAt" is null)
      or ("finishedAt" is not null and "outcome" is not null and "decision" is not null
        and ("decision" = 'retry') = ("retryAt" is not null)
        and "retryAt" >= "finishedAt"
        and (("outcome" = 'succeeded' and "decision" = 'succeeded')
          or ("outcome" = 'checkpointed' and "decision" in ('resume','deadline','retired'))
          or ("outcome" in ('failed','interrupted') and "decision" in ('retry','off','exhausted','deadline','retired'))))
    );
--> statement-breakpoint
-- Progress has the same write-once and terminal retention rules as a result.
CREATE TRIGGER "protectTaskCheckpoint" BEFORE UPDATE OR DELETE ON "TaskCheckpoints"
  FOR EACH ROW EXECUTE FUNCTION "protectTaskResult"();
