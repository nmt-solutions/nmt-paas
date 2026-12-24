CREATE TABLE "TaskResults" (
	"ownerId" text,
	"runId" uuid,
	"executionId" uuid NOT NULL,
	"generation" integer NOT NULL,
	"result" text NOT NULL,
	CONSTRAINT "TaskResults_pkey" PRIMARY KEY("ownerId","runId"),
	CONSTRAINT "task_result_size" CHECK (octet_length("result") between 1 and 16000000)
);
--> statement-breakpoint
ALTER TABLE "TaskRunOutbox" ADD COLUMN "notificationId" uuid;--> statement-breakpoint
ALTER TABLE "TaskRunOutbox" ADD COLUMN "dueAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL;--> statement-breakpoint
ALTER TABLE "TaskRunOutbox" ADD CONSTRAINT "TaskRunOutbox_notificationId_key" UNIQUE("notificationId");--> statement-breakpoint
CREATE INDEX "task_due" ON "TaskRunOutbox" ("dueAt");--> statement-breakpoint
ALTER TABLE "TaskResults" ADD CONSTRAINT "TaskResults_ownerId_runId_TaskRuns_ownerId_runId_fkey" FOREIGN KEY ("ownerId","runId") REFERENCES "TaskRuns"("ownerId","runId") ON DELETE CASCADE;


--> statement-breakpoint
-- Results share the input retention clock. A later cascade from the
-- acceptance row is already guarded by protectTaskAcceptance.
CREATE FUNCTION "protectTaskResult"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Task result is immutable';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "TaskRuns" r
    WHERE r."ownerId" = OLD."ownerId" AND r."runId" = OLD."runId"
      AND (r."terminalAt" IS NULL OR
        clock_timestamp() < r."terminalAt" + r."retentionDays" * interval '24 hours')
  ) THEN
    RAISE EXCEPTION 'Task result retention is active';
  END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "protectTaskResult" BEFORE UPDATE OR DELETE ON "TaskResults"
  FOR EACH ROW EXECUTE FUNCTION "protectTaskResult"();
