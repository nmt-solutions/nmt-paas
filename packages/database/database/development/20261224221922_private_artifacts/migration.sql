CREATE TABLE "ArtifactGrants" (
	"verifier" text PRIMARY KEY,
	"artifactId" uuid NOT NULL,
	"action" text NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ArtifactTransfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"artifactId" uuid NOT NULL,
	"ownerId" text NOT NULL,
	"monthStart" text NOT NULL,
	"bytes" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "Artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"ownerId" text NOT NULL,
	"projectId" integer NOT NULL,
	"environmentId" uuid NOT NULL,
	"serviceId" uuid NOT NULL,
	"requestId" uuid NOT NULL,
	"runId" uuid,
	"executionId" uuid,
	"generation" integer,
	"name" text NOT NULL,
	"bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"state" text NOT NULL,
	CONSTRAINT "artifact_request" UNIQUE("ownerId","requestId"),
	CONSTRAINT "artifact_length" CHECK ("bytes" between 1 and 16000000 and "sha256" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "artifact_execution" CHECK (num_nonnulls("runId","executionId","generation") in (0,3)),
	CONSTRAINT "artifact_state" CHECK ("state" in ('reserved','uploading','ready','failed','unknown','removing','removed'))
);
--> statement-breakpoint
ALTER TABLE "TaskResults" ADD COLUMN "artifactId" uuid;--> statement-breakpoint
ALTER TABLE "TaskResults" ALTER COLUMN "result" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "grant_expiry" ON "ArtifactGrants" ("expiresAt");--> statement-breakpoint
CREATE INDEX "artifact_outbound" ON "ArtifactTransfers" ("ownerId","monthStart");--> statement-breakpoint
CREATE INDEX "service_artifacts" ON "Artifacts" ("serviceId","createdAt");--> statement-breakpoint
ALTER TABLE "ArtifactGrants" ADD CONSTRAINT "ArtifactGrants_artifactId_Artifacts_id_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifacts"("id");--> statement-breakpoint
ALTER TABLE "ArtifactTransfers" ADD CONSTRAINT "ArtifactTransfers_artifactId_Artifacts_id_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifacts"("id");--> statement-breakpoint
ALTER TABLE "Artifacts" ADD CONSTRAINT "Artifacts_projectId_Projects_id_fkey" FOREIGN KEY ("projectId") REFERENCES "Projects"("id");--> statement-breakpoint
ALTER TABLE "Artifacts" ADD CONSTRAINT "Artifacts_serviceId_ProjectServices_id_fkey" FOREIGN KEY ("serviceId") REFERENCES "ProjectServices"("id");--> statement-breakpoint
ALTER TABLE "TaskResults" ADD CONSTRAINT "TaskResults_artifactId_Artifacts_id_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifacts"("id");--> statement-breakpoint
ALTER TABLE "TaskResults" ADD CONSTRAINT "task_result_location" CHECK (num_nonnulls("result","artifactId") = 1);

--> statement-breakpoint
-- Only the publication state changes. In particular a retry cannot substitute
-- a different service, payload, guest, deadline or storage address.
CREATE FUNCTION "protectArtifact"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'state') IS DISTINCT FROM (to_jsonb(OLD) - 'state') THEN
    RAISE EXCEPTION 'Artifact manifest is immutable';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "protectArtifact" BEFORE UPDATE ON "Artifacts"
  FOR EACH ROW EXECUTE FUNCTION "protectArtifact"();
