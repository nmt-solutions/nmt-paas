CREATE TABLE "TaskRunOutbox" (
	"ownerId" text,
	"runId" uuid,
	"createdAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "TaskRunOutbox_pkey" PRIMARY KEY("ownerId","runId")
);
--> statement-breakpoint
CREATE TABLE "TaskRuns" (
	"ownerId" text,
	"runId" uuid,
	"projectId" integer NOT NULL,
	"environmentId" uuid NOT NULL,
	"serviceId" uuid NOT NULL,
	"keyHash" text NOT NULL,
	"fingerprint" text NOT NULL,
	"parentRunId" uuid,
	"rootRunId" uuid NOT NULL,
	"depth" integer NOT NULL,
	"payload" text,
	"payloadBytes" integer NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"terminalAt" timestamp with time zone,
	"retentionDays" integer NOT NULL,
	"acceptedAt" timestamp with time zone DEFAULT statement_timestamp() NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	CONSTRAINT "TaskRuns_pkey" PRIMARY KEY("ownerId","runId"),
	CONSTRAINT "task_lineage" CHECK (
      ("parentRunId" IS NULL AND "rootRunId" = "runId" AND "depth" = 0)
      OR ("parentRunId" IS NOT NULL AND "rootRunId" <> "runId"
        AND "parentRunId" <> "runId" AND "depth" > 0)
    ),
	CONSTRAINT "task_payload_bytes" CHECK ("payloadBytes" > 0 AND octet_length("payload") = "payloadBytes"),
	CONSTRAINT "task_retention" CHECK ("retentionDays" > 0 AND (
      ("state" IN ('queued','running') AND "terminalAt" IS NULL AND "payload" IS NOT NULL)
      OR ("state" = 'terminal' AND "terminalAt" IS NOT NULL AND "terminalAt" >= "acceptedAt")
    )),
	CONSTRAINT "task_run_deadline" CHECK ("deadline" > "acceptedAt")
);
--> statement-breakpoint
CREATE TABLE "TaskTriggerCredentials" (
	"verifier" text PRIMARY KEY,
	"ownerId" text NOT NULL,
	"projectId" integer NOT NULL,
	"environmentId" uuid NOT NULL,
	"serviceId" uuid NOT NULL,
	"consumerId" uuid NOT NULL,
	"scope" text NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	CONSTRAINT "task_key_caller" CHECK ("serviceId" <> "consumerId")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "task_request_key" ON "TaskRuns" ("projectId","environmentId","keyHash");--> statement-breakpoint
CREATE INDEX "task_descendants" ON "TaskRuns" ("ownerId","rootRunId","parentRunId");--> statement-breakpoint
CREATE INDEX "task_run_history" ON "TaskRuns" ("serviceId","acceptedAt");--> statement-breakpoint
CREATE INDEX "task_queue_by_owner" ON "TaskRuns" ("ownerId") WHERE "state" = 'queued';--> statement-breakpoint
CREATE UNIQUE INDEX "one_backend_task_key" ON "TaskTriggerCredentials" ("serviceId","consumerId");--> statement-breakpoint
ALTER TABLE "TaskRunOutbox" ADD CONSTRAINT "TaskRunOutbox_ownerId_runId_TaskRuns_ownerId_runId_fkey" FOREIGN KEY ("ownerId","runId") REFERENCES "TaskRuns"("ownerId","runId");--> statement-breakpoint
ALTER TABLE "TaskRuns" ADD CONSTRAINT "TaskRuns_projectId_Projects_id_fkey" FOREIGN KEY ("projectId") REFERENCES "Projects"("id");--> statement-breakpoint
ALTER TABLE "TaskRuns" ADD CONSTRAINT "TaskRuns_serviceId_ProjectServices_id_fkey" FOREIGN KEY ("serviceId") REFERENCES "ProjectServices"("id");--> statement-breakpoint
ALTER TABLE "TaskRuns" ADD CONSTRAINT "TaskRuns_ownerId_runId_TaskReleasePins_ownerId_runId_fkey" FOREIGN KEY ("ownerId","runId") REFERENCES "TaskReleasePins"("ownerId","runId");--> statement-breakpoint
ALTER TABLE "TaskRuns" ADD CONSTRAINT "TaskRuns_ownerId_parentRunId_TaskRuns_ownerId_runId_fkey" FOREIGN KEY ("ownerId","parentRunId") REFERENCES "TaskRuns"("ownerId","runId");--> statement-breakpoint
ALTER TABLE "TaskTriggerCredentials" ADD CONSTRAINT "TaskTriggerCredentials_projectId_Projects_id_fkey" FOREIGN KEY ("projectId") REFERENCES "Projects"("id");--> statement-breakpoint
ALTER TABLE "TaskTriggerCredentials" ADD CONSTRAINT "TaskTriggerCredentials_serviceId_ProjectServices_id_fkey" FOREIGN KEY ("serviceId") REFERENCES "ProjectServices"("id");--> statement-breakpoint
ALTER TABLE "TaskTriggerCredentials" ADD CONSTRAINT "TaskTriggerCredentials_consumerId_ProjectServices_id_fkey" FOREIGN KEY ("consumerId") REFERENCES "ProjectServices"("id");

--> statement-breakpoint
-- Catalog 2026-11-07.3. Keep the key for BOTH 30-day windows, even
-- after expiry of the shorter plan-specific terminal data window.
CREATE FUNCTION "protectTaskAcceptance"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."terminalAt" IS NULL OR clock_timestamp() < GREATEST(
      OLD."acceptedAt" + interval '720 hours',
      OLD."terminalAt" + interval '720 hours'
    ) THEN
      RAISE EXCEPTION 'Task key retention is active';
    END IF;
    RETURN OLD;
  END IF;

  IF (OLD."terminalAt" IS NOT NULL AND NEW."terminalAt" IS DISTINCT FROM OLD."terminalAt")
    OR (to_jsonb(NEW) - ARRAY['state','terminalAt','payload'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['state','terminalAt','payload']) THEN
    RAISE EXCEPTION 'Task acceptance is immutable';
  END IF;
  IF NEW.payload IS DISTINCT FROM OLD.payload AND (
    NEW.payload IS NOT NULL OR OLD."terminalAt" IS NULL OR
    clock_timestamp() < OLD."terminalAt" + OLD."retentionDays" * interval '24 hours'
  ) THEN
    RAISE EXCEPTION 'Task payload retention is active';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "protectTaskAcceptance" BEFORE UPDATE OR DELETE ON "TaskRuns"
  FOR EACH ROW EXECUTE FUNCTION "protectTaskAcceptance"();
