CREATE TABLE "ExistingHosts" (
	"hostId" text PRIMARY KEY,
	"poolId" uuid NOT NULL,
	"bundleDigest" text NOT NULL,
	"nodeId" uuid NOT NULL UNIQUE,
	"name" text NOT NULL,
	"publicKey" text NOT NULL UNIQUE,
	"endpoint" text NOT NULL UNIQUE,
	"template" text NOT NULL,
	CONSTRAINT "host_key" CHECK ("publicKey" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "host_endpoint" CHECK ("endpoint" ~ '^https?://(127[.]0[.]0[.]1|[[]::1[]]):[1-9][0-9]{0,4}/api/v1$' and substring("endpoint" from ':([0-9]{1,5})/api/v1$')::integer <= 65535),
	CONSTRAINT "host_template" CHECK ("template" = 'existing-linux-v1'),
	CONSTRAINT "host_name" CHECK (length(trim("name")) between 1 and 64)
);
--> statement-breakpoint
ALTER TABLE "ProvisioningOperations" ADD COLUMN "attempt" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ProvisioningOperations" ADD COLUMN "checkingAt" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ProvisioningOperations" ADD COLUMN "cleanupRequested" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ProvisioningOperations" ADD COLUMN "preflightFailed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ExistingHosts" ADD CONSTRAINT "ExistingHosts_8p7fGzJjbUcB_fkey" FOREIGN KEY ("poolId","hostId","bundleDigest") REFERENCES "PoolMachines"("poolId","hostId","bundleDigest");--> statement-breakpoint
ALTER TABLE "ProvisioningOperations" DROP CONSTRAINT "machine_state", ADD CONSTRAINT "machine_state" CHECK ("state" in ('pending','uncertain','enrolled','cleaned'));--> statement-breakpoint
-- Serialize inventory registration across both namespaces. This lock is
-- never held over the network. Legacy manual enrollment remains separate.
CREATE FUNCTION protect_existing_host() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Existing host approval is immutable';
  END IF;
  PERFORM pg_advisory_xact_lock(2223, 110);
  IF EXISTS (
    SELECT 1 FROM "WorkloadNodes"
    WHERE id = NEW."nodeId" OR "hostId" = NEW."hostId" OR "publicKey" = NEW."publicKey"
  ) OR EXISTS (
    SELECT 1 FROM "ProvisioningOperations"
    WHERE "hostId" = NEW."hostId" AND state <> 'pending'
  ) THEN
    RAISE EXCEPTION 'Host identity already reserved';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER protect_existing_host BEFORE INSERT OR UPDATE OR DELETE ON "ExistingHosts"
  FOR EACH ROW EXECUTE FUNCTION protect_existing_host();
--> statement-breakpoint
CREATE FUNCTION require_host_enrollment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(2223, 110);
  IF EXISTS (
    SELECT 1 FROM "ExistingHosts"
    WHERE "nodeId" = NEW.id OR "hostId" = NEW."hostId" OR "publicKey" = NEW."publicKey"
  ) AND NOT EXISTS (
    SELECT 1 FROM "ExistingHosts" h
    JOIN "ProvisioningPools" p ON p.id = h."poolId"
    JOIN "ProvisioningOperations" o ON o."hostId" = h."hostId"
    WHERE h."nodeId" = NEW.id AND h."hostId" = NEW."hostId"
      AND h."publicKey" = NEW."publicKey" AND h."bundleDigest" = NEW."bundleDigest"
      AND p."operatorId" = NEW."ownerId" AND o.state = 'enrolled'
      AND NEW."enrolledAt" IS NOT NULL AND NEW.receipt IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Host identity reserved for approved enrollment';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER require_host_enrollment BEFORE INSERT ON "WorkloadNodes"
  FOR EACH ROW EXECUTE FUNCTION require_host_enrollment();
--> statement-breakpoint
CREATE FUNCTION protect_provisioning_operation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.state = 'pending' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'DELETE' OR OLD.state IN ('enrolled', 'cleaned')
    OR (OLD.state = 'uncertain' AND NEW.state = 'pending')
    OR (OLD."cleanupRequested" AND (NOT NEW."cleanupRequested" OR NEW.state = 'enrolled'))
    OR NEW.attempt < OLD.attempt
    OR (NEW.id, NEW."ownerId", NEW."requestId", NEW."poolId", NEW."hostId",
        NEW."bundleDigest", NEW.revision, NEW."costPaise", NEW."createdAt")
      IS DISTINCT FROM
       (OLD.id, OLD."ownerId", OLD."requestId", OLD."poolId", OLD."hostId",
        OLD."bundleDigest", OLD.revision, OLD."costPaise", OLD."createdAt") THEN
    RAISE EXCEPTION 'Issued machine commitment and identity are immutable';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER protect_provisioning_operation BEFORE UPDATE OR DELETE ON "ProvisioningOperations"
  FOR EACH ROW EXECUTE FUNCTION protect_provisioning_operation();
