CREATE TABLE "WorkloadNodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"ownerId" text NOT NULL,
	"name" text NOT NULL,
	"hostId" text NOT NULL UNIQUE,
	"publicKey" text NOT NULL UNIQUE,
	"bundleDigest" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"action" text,
	"challenge" uuid,
	"startedAt" timestamp with time zone,
	"finishedAt" timestamp with time zone,
	"receipt" jsonb,
	"enrolledAt" timestamp with time zone,
	"revokedAt" timestamp with time zone
);
--> statement-breakpoint
-- Keep a tombstone so even an old approval cannot reassign this host or key.
CREATE FUNCTION protect_workload_node() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR
     (OLD.id, OLD."ownerId", OLD."hostId", OLD."publicKey", OLD."bundleDigest")
       IS DISTINCT FROM
     (NEW.id, NEW."ownerId", NEW."hostId", NEW."publicKey", NEW."bundleDigest") OR
     (OLD."enrolledAt" IS NOT NULL AND NEW."enrolledAt" IS DISTINCT FROM OLD."enrolledAt") OR
     OLD."revokedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'Workload node identity is immutable';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER protect_workload_node BEFORE UPDATE OR DELETE ON "WorkloadNodes"
  FOR EACH ROW EXECUTE FUNCTION protect_workload_node();
