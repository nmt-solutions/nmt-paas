CREATE TABLE "SecurityAudit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"createdAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"principalId" text NOT NULL,
	"category" text NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"projectId" integer,
	"environmentId" uuid,
	"serviceId" uuid,
	"appId" integer,
	"nodeId" uuid,
	"targetId" uuid,
	"subjectId" uuid,
	"poolId" uuid,
	"revision" integer
);
--> statement-breakpoint
CREATE INDEX "audit_history" ON "SecurityAudit" ("principalId","createdAt","id");--> statement-breakpoint
CREATE INDEX "audit_category" ON "SecurityAudit" ("principalId","category","createdAt","id");--> statement-breakpoint
CREATE INDEX "audit_expiry" ON "SecurityAudit" ("createdAt","id");
--> statement-breakpoint
CREATE FUNCTION audit_pool_edit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SecurityAudit" ("principalId", category, actor, action, "poolId", revision)
  VALUES (NEW."operatorId", 'policy', 'Operator',
    CASE WHEN NEW.enabled AND NOT OLD.enabled THEN 'Provisioning enabled'
         WHEN OLD.enabled AND NOT NEW.enabled THEN 'Provisioning disabled'
         ELSE 'Provisioning policy updated' END,
    NEW.id, NEW.revision);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_pool AFTER UPDATE ON "ProvisioningPools"
FOR EACH ROW WHEN (NEW.revision <> OLD.revision) EXECUTE FUNCTION audit_pool_edit();

--> statement-breakpoint
CREATE FUNCTION audit_client_identity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  event_action text;
  event_actor text := 'Owner';
BEGIN
  IF TG_OP = 'INSERT' OR NEW.id <> OLD.id THEN
    event_action := CASE WHEN NEW."rotatedAt" IS NULL THEN 'Client credential issued'
                         ELSE 'Client credential rotated' END;
  ELSIF NEW."revokedAt" IS DISTINCT FROM OLD."revokedAt" THEN
    event_action := 'Client credential revoked';
  ELSIF NEW."lastUsedAt" IS DISTINCT FROM OLD."lastUsedAt" THEN
    event_actor := 'Service client';
    event_action := 'Deployment status read';
  ELSE
    RETURN NEW;
  END IF;

  INSERT INTO "SecurityAudit" ("principalId", category, actor, action, "projectId", "environmentId", "appId")
  SELECT NEW."ownerId", 'identity', event_actor, event_action, p.id, p."productionEnvironmentId", NEW."serviceId"
  FROM "Projects" p WHERE p.id = NEW."projectId";
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_client AFTER INSERT OR UPDATE ON "ServiceClientCredentials"
FOR EACH ROW EXECUTE FUNCTION audit_client_identity();

--> statement-breakpoint
CREATE INDEX secret_access_expiry ON "SecretAccessEvents" ("createdAt", id);
--> statement-breakpoint
-- Protect the security ledger even when a maintenance role has DELETE.
CREATE FUNCTION protect_audit_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD."createdAt" <= statement_timestamp() - interval '8760 hours' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Security history is retained for 365 days';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER protect_history BEFORE UPDATE OR DELETE ON "SecurityAudit"
FOR EACH ROW EXECUTE FUNCTION protect_audit_history();

--> statement-breakpoint
-- Record admission once, then only transitions that change the release
-- outcome. Heartbeats, delivery retries and user-supplied commands stay out.
CREATE FUNCTION audit_release() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  event_actor text := 'Release worker';
  event_action text;
  outcome text := NEW.release #>> '{provenance,outcome}';
BEGIN
  IF NEW.workload = 'build' THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.release->'push' IS NOT NULL THEN
        event_actor := 'Branch automation';
        event_action := 'Automatic release requested';
      ELSIF NEW.release->'apply' IS NOT NULL THEN
        event_actor := 'Owner';
        event_action := CASE NEW.release #>> '{apply,decision}'
          WHEN 'force' THEN 'Force apply requested'
          WHEN 'acknowledge' THEN 'Reviewed release requested'
          ELSE 'Release requested' END;
      END IF;
    ELSIF outcome IS DISTINCT FROM (OLD.release #>> '{provenance,outcome}') AND
          outcome IN ('published','failed','dependencies','source','access','secret','invalid','image','unconfirmed') THEN
      event_action := CASE outcome
        WHEN 'published' THEN 'Image published'
        WHEN 'unconfirmed' THEN 'Publication unconfirmed'
        ELSE 'Publication failed' END;
    ELSIF NEW.state <> OLD.state THEN
      event_action := CASE NEW.state
        WHEN 'rejected' THEN 'Release rejected'
        WHEN 'expired' THEN 'Release expired'
        WHEN 'released' THEN 'Build ended' END;
    END IF;
  ELSIF NEW.workload IN ('frontend','backend') AND
        NEW.execution->>'production' IS DISTINCT FROM OLD.execution->>'production' THEN
    event_action := CASE NEW.execution->>'production'
      WHEN 'serving' THEN 'Production switched'
      WHEN 'rolledBack' THEN 'Production rolled back'
      WHEN 'failed' THEN 'Production switch failed'
      WHEN 'timedOut' THEN 'Readiness timed out' END;
  END IF;
  IF event_action IS NOT NULL THEN
    INSERT INTO "SecurityAudit" ("principalId", category, actor, action, "projectId", "environmentId", "serviceId")
    VALUES (NEW."ownerId", 'release', event_actor, event_action, NEW."projectId", NEW."environmentId", NEW."serviceId");
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_release AFTER INSERT OR UPDATE OF state, release, execution ON "ResourceStarts"
FOR EACH ROW WHEN (NEW.release IS NOT NULL) EXECUTE FUNCTION audit_release();

--> statement-breakpoint
-- An inbox delivery schedules reconciliation. Audit the committed business
-- transition, not an unverified assertion or a repeated provider delivery.
CREATE FUNCTION audit_billing() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  principal text;
  subject uuid;
  event_actor text := 'Billing worker';
  event_action text;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.state = NEW.state THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'PaymentOrders' THEN
    SELECT "ownerId", "quoteId" INTO STRICT principal, subject
    FROM "AccountQuotes" WHERE "quoteId" = NEW."quoteId";
    IF TG_OP = 'INSERT' AND NEW.state = 'unknown' THEN
      event_actor := 'Owner';
      event_action := 'Checkout requested';
    ELSE
      event_action := CASE NEW.state
        WHEN 'pending' THEN 'Payment pending'
        WHEN 'failed' THEN 'Payment failed'
        WHEN 'authorized' THEN 'Payment authorized'
        WHEN 'expired' THEN 'Payment expired'
        WHEN 'review' THEN 'Payment needs review'
        WHEN 'granted' THEN 'Payment granted'
        WHEN 'refunded' THEN 'Payment refunded'
        WHEN 'disputed' THEN 'Payment disputed'
        ELSE 'Payment unconfirmed' END;
    END IF;
  ELSIF TG_TABLE_NAME = 'RenewalIntents' THEN
    principal := NEW."ownerId";
    subject := NEW.id;
    IF TG_OP = 'INSERT' THEN
      event_actor := 'Owner';
      event_action := CASE NEW."nextPlan"
        WHEN 'Free' THEN 'Cancellation scheduled'
        WHEN 'Starter' THEN 'Downgrade scheduled'
        ELSE 'Renewal requested' END;
    ELSE
      event_action := CASE NEW.state
        WHEN 'replacing' THEN 'Renewal replacement pending'
        WHEN 'ready' THEN 'Renewal ready'
        WHEN 'pending' THEN 'Renewal pending'
        WHEN 'authorized' THEN 'Renewal authorized'
        WHEN 'cancelled' THEN 'Renewal cancelled'
        WHEN 'review' THEN 'Renewal needs review'
        ELSE 'Renewal unconfirmed' END;
    END IF;
  ELSE
    -- Only attribute a charge with a known subscription. Unknown receipts
    -- must not create a record for an inferred account.
    SELECT "ownerId", id INTO principal, subject FROM "RenewalIntents"
    WHERE "subscriptionId" = NEW."subscriptionId";
    IF NOT FOUND THEN RETURN NEW; END IF;
    event_action := CASE NEW.state
      WHEN 'checking' THEN 'Renewal charge checking'
      WHEN 'waiting' THEN 'Renewal charge waiting'
      WHEN 'captured' THEN 'Renewal charge captured'
      WHEN 'refunding' THEN 'Renewal refund pending'
      WHEN 'refunded' THEN 'Renewal refunded'
      ELSE 'Renewal charge needs review' END;
  END IF;
  INSERT INTO "SecurityAudit" ("principalId", category, actor, action, "subjectId")
  VALUES (principal, 'billing', event_actor, event_action, subject);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_payment AFTER INSERT OR UPDATE OF state ON "PaymentOrders"
FOR EACH ROW EXECUTE FUNCTION audit_billing();
--> statement-breakpoint
CREATE TRIGGER audit_renewal AFTER INSERT OR UPDATE OF state ON "RenewalIntents"
FOR EACH ROW EXECUTE FUNCTION audit_billing();
--> statement-breakpoint
CREATE TRIGGER audit_charge AFTER INSERT OR UPDATE OF state ON "RenewalCharges"
FOR EACH ROW EXECUTE FUNCTION audit_billing();

--> statement-breakpoint
CREATE FUNCTION audit_backup() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  event_action text;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.state = NEW.state THEN
    RETURN NEW;
  END IF;
  event_action := CASE NEW.state
    WHEN 'queued' THEN 'Snapshot requested'
    WHEN 'writing' THEN 'Backup started'
    WHEN 'verified' THEN 'Backup verified'
    WHEN 'unavailable' THEN 'Backup unavailable'
    WHEN 'failed' THEN 'Backup failed'
    WHEN 'removing' THEN 'Backup removal started'
    WHEN 'expired' THEN 'Backup expired' END;
  IF event_action IS NOT NULL THEN
    INSERT INTO "SecurityAudit" ("principalId", category, actor, action, "projectId", "environmentId", "serviceId", "subjectId")
    VALUES (NEW."ownerId", 'backup',
      CASE WHEN NEW.kind='manual' AND NEW.state='queued' THEN 'Owner' ELSE 'Backup worker' END,
      event_action, NEW."projectId", NEW."environmentId", NEW."serviceId", NEW.id);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_backup AFTER INSERT OR UPDATE OF state ON "PostgresBackups"
FOR EACH ROW EXECUTE FUNCTION audit_backup();

--> statement-breakpoint
-- Do not let an adapter add free-form text to a diagnostic surface. Adding
-- a new operation requires reviewing its public label with the migration.
ALTER TABLE "SecurityAudit"
  ADD CONSTRAINT audit_actor CHECK (actor IN (
    'Owner','Operator','Service client','Database broker','Build worker',
    'Runtime controller','Release worker','Branch automation','Billing worker',
    'Backup worker','Provisioner','Unspecified'
  )),
  ADD CONSTRAINT audit_action CHECK (
    (category='identity' AND action IN (
      'Signed in','Administrator verified','Session revoked','Revocation unconfirmed',
      'Node enrolled','Node identity revoked',
      'Client credential issued','Client credential rotated','Client credential revoked','Deployment status read'
    )) OR
    (category='secret' AND action IN (
      'Secrets listed','Secret created','Secret updated','Secret checked','Build secret accessed',
      'Secret access changed','Secret key rotated','Secret revoked','Secret recovered'
    )) OR
    (category='policy' AND action IN (
      'Provisioning enabled','Provisioning disabled','Provisioning policy updated','Recovery window updated',
      'Node drain requested','Node resumed'
    )) OR
    (category='release' AND action IN (
      'Automatic release requested','Force apply requested','Reviewed release requested','Release requested',
      'Image published','Publication unconfirmed','Publication failed','Release rejected','Release expired',
      'Build ended','Production switched','Production rolled back','Production switch failed','Readiness timed out'
    )) OR
    (category='command' AND action IN (
      'Runtime inspection requested','Runtime start requested','Runtime stop requested',
      'Runtime result unconfirmed','Runtime command denied','Runtime running','Runtime stopped',
      'Service start requested','Service stop requested','Service restart requested','Service resize requested',
      'Recovery stop requested','Recovery stop confirmed'
    )) OR
    (category='backup' AND action IN (
      'Snapshot requested','Backup started','Backup verified','Backup unavailable','Backup failed',
      'Backup removal started','Backup expired','Backup check requested'
    )) OR
    (category='billing' AND action IN (
      'Checkout requested','Payment pending','Payment failed','Payment authorized','Payment expired',
      'Payment needs review','Payment granted','Payment refunded','Payment disputed','Payment unconfirmed',
      'Cancellation scheduled','Downgrade scheduled','Renewal requested','Renewal replacement pending',
      'Renewal ready','Renewal pending','Renewal authorized','Renewal cancelled','Renewal needs review',
      'Renewal unconfirmed','Renewal charge checking','Renewal charge waiting','Renewal charge captured',
      'Renewal refund pending','Renewal refunded','Renewal charge needs review'
    ))
  );
--> statement-breakpoint
-- Historical receipts identify the account. They did not always distinguish
-- a broker from the owner, so do not infer a human actor for those reads.
INSERT INTO "SecurityAudit" (id, "createdAt", "principalId", category, actor, action,
                             "projectId", "environmentId", "serviceId", "subjectId", revision)
SELECT e.id, e."createdAt", e."actorId", 'secret',
  CASE WHEN e.action='build' THEN 'Build worker' ELSE 'Unspecified' END,
  labels.description, e."projectId", e."environmentId", e."serviceId", e."secretId", e.version
FROM "SecretAccessEvents" e
JOIN (VALUES
  ('list','Secrets listed'), ('create','Secret created'), ('update','Secret updated'),
  ('verify','Secret checked'), ('build','Build secret accessed'), ('bind','Secret access changed'),
  ('rotate','Secret key rotated'), ('revoke','Secret revoked'), ('recover','Secret recovered')
) AS labels(action,description) ON labels.action=e.action
WHERE e."createdAt" > statement_timestamp() - interval '8760 hours';

--> statement-breakpoint
CREATE FUNCTION audit_node_authority() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  event_actor text := 'Operator';
  event_category text := 'identity';
  event_action text;
BEGIN
  IF NEW."revokedAt" IS NOT NULL AND OLD."revokedAt" IS NULL THEN
    event_action := 'Node identity revoked';
    IF EXISTS (SELECT 1 FROM "WorkerRetirements" WHERE "nodeId"=NEW.id) THEN
      event_actor := 'Provisioner';
    END IF;
  ELSIF NEW."enrolledAt" IS NOT NULL AND OLD."enrolledAt" IS NULL THEN
    event_action := 'Node enrolled';
    IF TG_OP='INSERT' THEN event_actor := 'Provisioner'; END IF;
  ELSIF NEW."drainingAt" IS DISTINCT FROM OLD."drainingAt" THEN
    event_category := 'policy';
    event_action := CASE WHEN NEW."drainingAt" IS NULL THEN 'Node resumed' ELSE 'Node drain requested' END;
  ELSE
    RETURN NEW;
  END IF;
  INSERT INTO "SecurityAudit" ("principalId", category, actor, action, "nodeId", revision)
  VALUES (NEW."ownerId", event_category, event_actor, event_action, NEW.id, NEW.revision);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_node AFTER INSERT OR UPDATE OF "enrolledAt","revokedAt","drainingAt" ON "WorkloadNodes"
FOR EACH ROW EXECUTE FUNCTION audit_node_authority();
