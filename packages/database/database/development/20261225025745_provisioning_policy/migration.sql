CREATE TABLE "PoolMachines" (
	"hostId" text PRIMARY KEY,
	"poolId" uuid NOT NULL,
	"bundleDigest" text NOT NULL,
	"quarantined" boolean DEFAULT true NOT NULL,
	CONSTRAINT "PoolMachines_poolId_hostId_bundleDigest_unique" UNIQUE("poolId","hostId","bundleDigest"),
	CONSTRAINT "machine_pin" CHECK ("hostId" ~ '^[0-9a-f]{64}$' and "bundleDigest" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "ProvisioningOperations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"ownerId" text NOT NULL,
	"requestId" uuid NOT NULL,
	"poolId" uuid NOT NULL,
	"hostId" text NOT NULL UNIQUE,
	"bundleDigest" text NOT NULL,
	"revision" integer NOT NULL,
	"costPaise" integer NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"createdAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "ProvisioningOperations_ownerId_requestId_unique" UNIQUE("ownerId","requestId"),
	CONSTRAINT "machine_cost" CHECK ("costPaise" >= 0),
	CONSTRAINT "machine_state" CHECK ("state" in ('pending','uncertain'))
);
--> statement-breakpoint
CREATE TABLE "ProvisioningPools" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"operatorId" text NOT NULL,
	"name" text NOT NULL,
	"costPaise" integer NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"maxNodes" integer DEFAULT 4 NOT NULL,
	"budgetPaise" integer DEFAULT 0 NOT NULL,
	"costApproved" boolean DEFAULT false NOT NULL,
	"updatedAt" timestamp with time zone,
	CONSTRAINT "ProvisioningPools_operatorId_name_unique" UNIQUE("operatorId","name"),
	CONSTRAINT "pool_price" CHECK ("costPaise" >= 0),
	CONSTRAINT "pool_budget" CHECK ("budgetPaise" >= 0),
	CONSTRAINT "pool_limit" CHECK ("maxNodes" between 1 and 4),
	CONSTRAINT "pool_revision" CHECK ("revision" >= 0)
);
--> statement-breakpoint
ALTER TABLE "PoolMachines" ADD CONSTRAINT "PoolMachines_poolId_ProvisioningPools_id_fkey" FOREIGN KEY ("poolId") REFERENCES "ProvisioningPools"("id");--> statement-breakpoint
ALTER TABLE "ProvisioningOperations" ADD CONSTRAINT "ProvisioningOperations_YzP59Qua5Og1_fkey" FOREIGN KEY ("ownerId","requestId") REFERENCES "ResourceStarts"("ownerId","requestId");--> statement-breakpoint
ALTER TABLE "ProvisioningOperations" ADD CONSTRAINT "ProvisioningOperations_I3sgMRnuy6Yw_fkey" FOREIGN KEY ("poolId","hostId","bundleDigest") REFERENCES "PoolMachines"("poolId","hostId","bundleDigest");

--> statement-breakpoint
-- All producers leave the host wait through ResourceStarts, including
-- expiry, retirement, account waits and placement on existing capacity.
-- Keep uncertain work even when the originating request ends.
CREATE FUNCTION withdraw_machine_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.state <> 'waiting' OR NEW.reason IS DISTINCT FROM 'host' THEN
    DELETE FROM "ProvisioningOperations"
      WHERE "ownerId" = OLD."ownerId" AND "requestId" = OLD."requestId"
        AND state = 'pending';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER withdraw_machine_plan
BEFORE UPDATE OF state, reason OR DELETE ON "ResourceStarts"
FOR EACH ROW WHEN (OLD.state = 'waiting' AND OLD.reason = 'host')
EXECUTE FUNCTION withdraw_machine_plan();

--> statement-breakpoint
CREATE FUNCTION quarantine_pool_machine() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Serialize withdrawal with the planner without giving the console
  -- UPDATE permission on the trusted machine inventory.
  PERFORM id FROM "ProvisioningPools" WHERE id = NEW."poolId" FOR UPDATE;
  DELETE FROM "ProvisioningOperations"
    WHERE "hostId" = NEW."hostId" AND state = 'pending';
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER quarantine_pool_machine
AFTER UPDATE OF quarantined ON "PoolMachines"
FOR EACH ROW WHEN (NEW.quarantined)
EXECUTE FUNCTION quarantine_pool_machine();

--> statement-breakpoint
-- A new operator, price or identity needs a new approval. In particular,
-- a cost increase must never inherit a previous checkbox and budget.
CREATE FUNCTION protect_pool_registration() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW."operatorId", NEW.name, NEW."costPaise") IS DISTINCT FROM
     (OLD.id, OLD."operatorId", OLD.name, OLD."costPaise") THEN
    RAISE EXCEPTION 'Pool identity and price are immutable';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER protect_pool_registration
BEFORE UPDATE ON "ProvisioningPools"
FOR EACH ROW EXECUTE FUNCTION protect_pool_registration();
