CREATE TABLE "WorkerRetirements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"operationId" uuid NOT NULL UNIQUE,
	"nodeId" uuid NOT NULL UNIQUE,
	"approval" text NOT NULL,
	"startedAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"checkingAt" timestamp with time zone,
	"stage" text DEFAULT 'draining' NOT NULL,
	"problem" text,
	"fence" jsonb,
	"sanitization" jsonb,
	"commandId" uuid UNIQUE,
	"release" jsonb,
	"releasedAt" timestamp with time zone,
	CONSTRAINT "retirement_progress" CHECK (
      "attempt" >= 0 and "stage" in ('draining','fenced','revoked','releasing','released')
      and ("fence" is not null) = ("stage" <> 'draining')
      and ("sanitization" is not null) = ("stage" in ('releasing','released'))
      and ("commandId" is not null) = ("sanitization" is not null)
      and ("release" is not null) = ("stage" = 'released')
      and ("releasedAt" is not null) = ("release" is not null))
);
--> statement-breakpoint
ALTER TABLE "WorkerRetirements" ADD CONSTRAINT "WorkerRetirements_operationId_ProvisioningOperations_id_fkey" FOREIGN KEY ("operationId") REFERENCES "ProvisioningOperations"("id");--> statement-breakpoint
ALTER TABLE "WorkerRetirements" ADD CONSTRAINT "WorkerRetirements_nodeId_WorkloadNodes_id_fkey" FOREIGN KEY ("nodeId") REFERENCES "WorkloadNodes"("id");
--> statement-breakpoint
-- Keep the original enrollment and its price. Even a stale node controller
-- cannot turn a retirement into an ordinary, reversible drain.
CREATE FUNCTION protect_retiring_node() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  progress text;
BEGIN
  SELECT stage INTO progress FROM "WorkerRetirements" WHERE "nodeId" = OLD.id;
  IF FOUND AND (
    progress <> 'revoked' OR NEW."revokedAt" IS NULL OR
    NEW."drainingAt" IS DISTINCT FROM OLD."drainingAt" OR NEW.receipt IS NOT NULL OR
    NEW.challenge IS NOT NULL OR NEW.action IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Worker retirement prevents node changes';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER protect_retiring_node BEFORE UPDATE ON "WorkloadNodes"
  FOR EACH ROW EXECUTE FUNCTION protect_retiring_node();
--> statement-breakpoint
CREATE FUNCTION protect_worker_retirement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.stage <> 'draining' OR NEW.attempt <> 0 OR NOT EXISTS (
      SELECT 1 FROM "ProvisioningOperations" o
      JOIN "ExistingHosts" h ON h."hostId" = o."hostId"
      JOIN "WorkloadNodes" n ON n.id = h."nodeId" AND n."hostId" = h."hostId"
      WHERE o.id = NEW."operationId" AND o.state = 'enrolled' AND o."maasStage" = 'deployed'
        AND h."maasSystemId" IS NOT NULL AND n.id = NEW."nodeId"
        AND n."drainingAt" IS NOT NULL AND n."revokedAt" IS NULL
    ) THEN
      RAISE EXCEPTION 'Retirement requires a draining ephemeral worker';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' OR OLD.stage = 'released' OR NEW.attempt < OLD.attempt OR
    (NEW.id, NEW."operationId", NEW."nodeId", NEW.approval, NEW."startedAt") IS DISTINCT FROM
    (OLD.id, OLD."operationId", OLD."nodeId", OLD.approval, OLD."startedAt") OR
    (OLD.fence IS NOT NULL AND NEW.fence IS DISTINCT FROM OLD.fence) OR
    (OLD.sanitization IS NOT NULL AND NEW.sanitization IS DISTINCT FROM OLD.sanitization) OR
    (NEW.stage <> OLD.stage AND (OLD."checkingAt" IS NULL OR NEW.stage <> CASE OLD.stage
      WHEN 'draining' THEN 'fenced'
      WHEN 'fenced' THEN 'revoked'
      WHEN 'revoked' THEN 'releasing'
      WHEN 'releasing' THEN 'released'
    END)) THEN
    RAISE EXCEPTION 'Worker retirement history is immutable';
  END IF;
  IF OLD."commandId" IS NOT NULL AND NEW."commandId" IS DISTINCT FROM OLD."commandId" THEN
    IF NEW.stage <> 'releasing' OR OLD."checkingAt" IS NULL THEN
      RAISE EXCEPTION 'Retirement retry requires a current release claim';
    END IF;
    -- Preserve the original scan and all superseded command identities.
    NEW.sanitization := jsonb_set(OLD.sanitization, '{rejectedCommands}',
      coalesce(OLD.sanitization->'rejectedCommands', '[]'::jsonb) || to_jsonb(OLD."commandId"));
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER protect_worker_retirement BEFORE INSERT OR UPDATE OR DELETE ON "WorkerRetirements"
  FOR EACH ROW EXECUTE FUNCTION protect_worker_retirement();
