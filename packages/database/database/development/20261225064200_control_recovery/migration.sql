-- Bind even a fresh, unenrolled local installation to its original database.
-- The deployment supplies cluster_name outside the PostgreSQL restore.
CREATE TABLE "ControlPlane" (
  singleton boolean PRIMARY KEY DEFAULT true CONSTRAINT control_singleton CHECK (singleton),
  cluster text NOT NULL DEFAULT current_setting('cluster_name'),
  db text NOT NULL DEFAULT current_database(),
  epoch uuid,
  activation uuid DEFAULT gen_random_uuid(),
  checkpoint uuid,
  "recoveredAt" timestamptz
);
--> statement-breakpoint
INSERT INTO "ControlPlane" DEFAULT VALUES;
--> statement-breakpoint
ALTER TABLE "Deployments" ADD COLUMN "controlFenced" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
-- Independent inventory custodians alone can clear a matching quarantine.
CREATE TABLE "ControlNodeHolds" (
  "nodeId" uuid PRIMARY KEY REFERENCES "WorkloadNodes"(id),
  epoch uuid NOT NULL,
  revision integer NOT NULL
);
--> statement-breakpoint
-- Existing policy and credential triggers normally describe human actions.
-- During the sealed migration the runtime performs these changes itself.
CREATE FUNCTION audit_control_recovery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT FROM "ControlPlane" WHERE checkpoint IS NOT NULL) THEN
    NEW.actor := 'Runtime controller';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_control_recovery BEFORE INSERT ON "SecurityAudit"
FOR EACH ROW WHEN (NEW.action IN ('Node drain requested','Client credential revoked','Provisioning disabled'))
EXECUTE FUNCTION audit_control_recovery();
