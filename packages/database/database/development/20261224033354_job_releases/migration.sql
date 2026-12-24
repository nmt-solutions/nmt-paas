CREATE TABLE "JobReleases" (
	"ownerId" text,
	"releaseId" uuid,
	"serviceId" uuid NOT NULL,
	"version" integer NOT NULL,
	"implementation" jsonb NOT NULL,
	CONSTRAINT "JobReleases_pkey" PRIMARY KEY("ownerId","releaseId"),
	CONSTRAINT "job_version_positive" CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE TABLE "TaskReleasePins" (
	"ownerId" text,
	"runId" uuid,
	"releaseId" uuid NOT NULL,
	"taskId" text NOT NULL,
	"origin" jsonb NOT NULL,
	"hardware" jsonb NOT NULL,
	CONSTRAINT "TaskReleasePins_pkey" PRIMARY KEY("ownerId","runId")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "job_service_version" ON "JobReleases" ("serviceId","version");--> statement-breakpoint
CREATE INDEX "pins_by_job_release" ON "TaskReleasePins" ("ownerId","releaseId");--> statement-breakpoint
ALTER TABLE "JobReleases" ADD CONSTRAINT "JobReleases_serviceId_ProjectServices_id_fkey" FOREIGN KEY ("serviceId") REFERENCES "ProjectServices"("id");--> statement-breakpoint
ALTER TABLE "JobReleases" ADD CONSTRAINT "JobReleases_i41PQ7qiw865_fkey" FOREIGN KEY ("ownerId","releaseId") REFERENCES "ResourceStarts"("ownerId","requestId") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "TaskReleasePins" ADD CONSTRAINT "TaskReleasePins_q4dALVRxSJAu_fkey" FOREIGN KEY ("ownerId","releaseId") REFERENCES "JobReleases"("ownerId","releaseId");
--> statement-breakpoint
-- Compatibility state stays on the build. A new implementation always
-- needs a distinct release, even if it has the same task IDs.
CREATE FUNCTION "rejectJobVersionEdit"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Job releases and task pins are immutable';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "protectJobRelease" BEFORE UPDATE ON "JobReleases"
  FOR EACH ROW EXECUTE FUNCTION "rejectJobVersionEdit"();
--> statement-breakpoint
CREATE TRIGGER "protectTaskReleasePin" BEFORE UPDATE ON "TaskReleasePins"
  FOR EACH ROW EXECUTE FUNCTION "rejectJobVersionEdit"();
