CREATE TABLE "TaskAttempts" (
	"ownerId" text,
	"runId" uuid,
	"number" integer,
	"requestId" uuid NOT NULL,
	"startedAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"finishedAt" timestamp with time zone,
	"outcome" text,
	"decision" text,
	"retryAt" timestamp with time zone,
	CONSTRAINT "TaskAttempts_pkey" PRIMARY KEY("ownerId","runId","number"),
	CONSTRAINT "task_attempt_number" CHECK ("number" between 1 and 11),
	CONSTRAINT "task_attempt_outcome" CHECK (
      ("finishedAt" is null and "outcome" is null and "decision" is null and "retryAt" is null)
      or ("finishedAt" is not null and "outcome" is not null and "decision" is not null
        and ("decision" = 'retry') = ("retryAt" is not null)
        and "retryAt" >= "finishedAt"
        and (("outcome" = 'succeeded' and "decision" = 'succeeded')
          or ("outcome" in ('failed','interrupted') and "decision" in ('retry','off','exhausted','deadline','retired'))))
    )
);
--> statement-breakpoint
ALTER TABLE "TaskRuns" ADD COLUMN "retryLimit" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "task_attempt_request" ON "TaskAttempts" ("ownerId","requestId");--> statement-breakpoint
CREATE UNIQUE INDEX "task_one_active_attempt" ON "TaskAttempts" ("ownerId","runId") WHERE "finishedAt" is null;--> statement-breakpoint
ALTER TABLE "TaskAttempts" ADD CONSTRAINT "TaskAttempts_ownerId_runId_TaskRuns_ownerId_runId_fkey" FOREIGN KEY ("ownerId","runId") REFERENCES "TaskRuns"("ownerId","runId") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "TaskAttempts" ADD CONSTRAINT "TaskAttempts_4Vf8KyLsh0lZ_fkey" FOREIGN KEY ("ownerId","requestId") REFERENCES "ResourceStarts"("ownerId","requestId");--> statement-breakpoint
ALTER TABLE "TaskRuns" ADD CONSTRAINT "task_retry_limit" CHECK ("retryLimit" between 0 and 10);
--> statement-breakpoint
-- Before retries, only the initial request could exist. Preserve its live
-- authority or completed outcome. An expired queue entry had no attempt.
INSERT INTO "TaskAttempts" ("ownerId", "runId", "number", "requestId", "startedAt", "finishedAt", outcome, decision)
SELECT r."ownerId", r."runId", 1, s."requestId", s."createdAt", r."terminalAt",
  CASE WHEN r.state = 'terminal' THEN coalesce(s.execution->>'taskOutcome', 'interrupted') END,
  CASE WHEN r.state = 'terminal' THEN
    CASE WHEN s.execution->>'taskOutcome' = 'succeeded' THEN 'succeeded' ELSE 'off' END
  END
FROM "TaskRuns" r JOIN "ResourceStarts" s
  ON s."ownerId" = r."ownerId" AND s."requestId" = r."runId"
  AND s."serviceId" = r."serviceId" AND s."projectId" = r."projectId"
  AND s."environmentId" = r."environmentId"
WHERE s.workload = 'task-attempt' AND s.execution->>'taskGrant' IS NOT NULL
  AND r.state IN ('running','terminal');
--> statement-breakpoint
-- A claim can be settled once. Preserve that decision until the accepted
-- run itself is removed after both retention windows.
CREATE FUNCTION "protectTaskAttempt"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (
      SELECT 1 FROM "TaskRuns"
      WHERE "ownerId" = OLD."ownerId" AND "runId" = OLD."runId"
    ) THEN
      RAISE EXCEPTION 'Task attempt retention is active';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."finishedAt" IS NOT NULL OR NEW."finishedAt" IS NULL OR
    (NEW."ownerId", NEW."runId", NEW.number, NEW."requestId", NEW."startedAt") IS DISTINCT FROM
    (OLD."ownerId", OLD."runId", OLD.number, OLD."requestId", OLD."startedAt") THEN
    RAISE EXCEPTION 'Task attempt identity and decisions are immutable';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "protectTaskAttempt" BEFORE UPDATE OR DELETE ON "TaskAttempts"
  FOR EACH ROW EXECUTE FUNCTION "protectTaskAttempt"();
