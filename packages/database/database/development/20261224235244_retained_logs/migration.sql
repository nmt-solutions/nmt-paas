ALTER TABLE "Deployments" ADD COLUMN "logNotice" text;--> statement-breakpoint
ALTER TABLE "Deployments" ADD COLUMN "logRetentionDays" integer;--> statement-breakpoint
ALTER TABLE "Deployments" ADD COLUMN "logExpiresAt" timestamp with time zone;
--> statement-breakpoint
-- Imported app executions predate plan pins. Use the best recorded end
-- time for finished builds. Cleanup and publication cannot restart the clock.
UPDATE "Deployments" d SET "logRetentionDays" = CASE (
  SELECT plan FROM "UserAccounts" WHERE "ownerId"=d."userId"
) WHEN 'Pro' THEN 30 WHEN 'Starter' THEN 14 ELSE 7 END;
--> statement-breakpoint
UPDATE "Deployments"
SET "logExpiresAt" = coalesce("modifiedAt","createdAt") + "logRetentionDays" * interval '24 hours'
WHERE "executionComplete" OR status IN ('success','failed');
--> statement-breakpoint
CREATE FUNCTION "endDeploymentLog"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."logExpiresAt" IS NULL AND (NEW."executionComplete" OR NEW.status IN ('success','failed')) THEN
    NEW."logExpiresAt" := clock_timestamp() + coalesce(NEW."logRetentionDays",7) * interval '24 hours';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "endDeploymentLog" BEFORE INSERT OR UPDATE OF status,"executionComplete" ON "Deployments"
FOR EACH ROW EXECUTE FUNCTION "endDeploymentLog"();
--> statement-breakpoint
-- The immutable acceptance outlives inline values. Lock it even after
-- collection has freed the primary key of a result or a checkpoint.
CREATE FUNCTION "requireActiveTaskData"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "TaskRuns"
    WHERE "ownerId"=NEW."ownerId" AND "runId"=NEW."runId" AND state <> 'terminal'
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cannot write data for a missing or terminal task run';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "requireActiveTaskResult" BEFORE INSERT ON "TaskResults"
FOR EACH ROW EXECUTE FUNCTION "requireActiveTaskData"();
--> statement-breakpoint
CREATE TRIGGER "requireActiveTaskCheckpoint" BEFORE INSERT ON "TaskCheckpoints"
FOR EACH ROW EXECUTE FUNCTION "requireActiveTaskData"();
