ALTER TABLE "TaskReleasePins" ADD COLUMN "hookHardware" jsonb;--> statement-breakpoint
ALTER TABLE "TaskAttempts" ADD COLUMN "hookNumber" integer;--> statement-breakpoint
ALTER TABLE "TaskRuns" ADD COLUMN "hooks" jsonb;--> statement-breakpoint
ALTER TABLE "TaskRuns" ADD COLUMN "hookState" text;--> statement-breakpoint
ALTER TABLE "TaskRuns" ADD CONSTRAINT "terminal_task_hook" CHECK ("hookState" is null or (
      "state" = 'terminal' and "hooks" is not null
      and "hooks" ? (case when "cancelRequestedAt" is null then 'onFailure' else 'onCancel' end)
      and "hookState" in ('queued','running','succeeded','failed','interrupted','expired')
    ));--> statement-breakpoint
ALTER TABLE "TaskAttempts" DROP CONSTRAINT "task_attempt_number", ADD CONSTRAINT "task_attempt_number" CHECK ("number" between 1 and 10011 + coalesce("hookNumber", 0)
      and "hookNumber" between 1 and 3);--> statement-breakpoint
-- The first cancellation is durable. Keep the original acceptance, payload
-- and idempotency protections, including both 30-day retention windows.
CREATE OR REPLACE FUNCTION "protectTaskAcceptance"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  mutable text[] := ARRAY['state','terminalAt','payload','cancelRequestedAt','hookState'];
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
    OR ((OLD."terminalAt" IS NOT NULL OR OLD."cancelRequestedAt" IS NOT NULL)
        AND NEW."cancelRequestedAt" IS DISTINCT FROM OLD."cancelRequestedAt")
    OR (to_jsonb(NEW) - mutable) IS DISTINCT FROM (to_jsonb(OLD) - mutable) THEN
    RAISE EXCEPTION 'Task acceptance is immutable';
  END IF;
  -- Only one hook can follow a terminal run. A stale worker cannot
  -- schedule a second hook or undo its recorded outcome.
  IF NEW."hookState" IS DISTINCT FROM OLD."hookState" AND (
    NEW."hookState" IS NULL OR (
      (OLD."hookState" IS NULL AND OLD."terminalAt" IS NULL AND NEW."hookState" = 'queued')
      OR (OLD."hookState" = 'queued' AND NEW."hookState" IN ('running','expired'))
      OR (OLD."hookState" = 'running' AND NEW."hookState" IN ('queued','succeeded','failed','interrupted'))
    ) IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'Invalid task hook transition';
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
-- A claim can be settled once. Preserve that decision until the accepted
-- run itself is removed after both retention windows.
CREATE OR REPLACE FUNCTION "protectTaskAttempt"() RETURNS trigger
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

  IF NEW."hookNumber" IS DISTINCT FROM OLD."hookNumber" OR OLD."finishedAt" IS NOT NULL OR NEW."finishedAt" IS NULL OR
    (NEW."ownerId", NEW."runId", NEW.number, NEW."requestId", NEW."startedAt") IS DISTINCT FROM
    (OLD."ownerId", OLD."runId", OLD.number, OLD."requestId", OLD."startedAt") THEN
    RAISE EXCEPTION 'Task attempt identity and decisions are immutable';
  END IF;
  RETURN NEW;
END;
$$;
