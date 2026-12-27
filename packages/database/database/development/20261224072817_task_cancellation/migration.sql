ALTER TABLE "TaskRuns" ADD COLUMN "cancelRequestedAt" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "TaskRuns" ADD CONSTRAINT "task_cancel_request" CHECK ("cancelRequestedAt" IS NULL OR (
        "state" <> 'queued' AND "cancelRequestedAt" >= "acceptedAt"
        AND "cancelRequestedAt" < "deadline"
      ));--> statement-breakpoint
ALTER TABLE "TaskAttempts" DROP CONSTRAINT "task_attempt_outcome", ADD CONSTRAINT "task_attempt_outcome" CHECK (
      ("finishedAt" is null and "outcome" is null and "decision" is null and "retryAt" is null)
      or ("finishedAt" is not null and "outcome" is not null and "decision" is not null
        and ("decision" = 'retry') = ("retryAt" is not null)
        and "retryAt" >= "finishedAt"
        and (("outcome" = 'succeeded' and "decision" = 'succeeded')
          or ("outcome" = 'checkpointed' and "decision" in ('resume','deadline','cancelled','retired'))
          or ("outcome" in ('failed','interrupted') and "decision" in ('retry','off','exhausted','deadline','cancelled','retired'))))
    );
--> statement-breakpoint
-- The first cancellation is durable. Keep the original acceptance, payload
-- and idempotency protections, including both 30-day retention windows.
CREATE OR REPLACE FUNCTION "protectTaskAcceptance"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  mutable text[] := ARRAY['state','terminalAt','payload','cancelRequestedAt'];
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
  IF NEW.payload IS DISTINCT FROM OLD.payload AND (
    NEW.payload IS NOT NULL OR OLD."terminalAt" IS NULL OR
    clock_timestamp() < OLD."terminalAt" + OLD."retentionDays" * interval '24 hours'
  ) THEN
    RAISE EXCEPTION 'Task payload retention is active';
  END IF;
  RETURN NEW;
END;
$$;
