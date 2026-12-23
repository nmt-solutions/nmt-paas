CREATE TABLE "PostgresBackups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"submissionId" uuid,
	"ownerId" text NOT NULL,
	"projectId" integer NOT NULL,
	"serviceId" uuid NOT NULL,
	"environmentId" uuid NOT NULL,
	"requestId" uuid NOT NULL,
	"executionId" uuid NOT NULL,
	"volumeId" uuid NOT NULL,
	"kind" text NOT NULL,
	"state" text NOT NULL,
	"failure" text,
	"createdAt" bigint NOT NULL,
	"verifiedAt" bigint,
	"expiresAt" bigint NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"manifest" jsonb,
	"bytes" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "backup_kind" CHECK ("kind" in ('manual','scheduled')),
	CONSTRAINT "backup_state" CHECK ("state" in ('queued','writing','verified','checking','unavailable','failed','removing','expired')),
	CONSTRAINT "backup_reservation" CHECK ("bytes" >= 0 AND
    ("bytes"=0 OR ("manifest" IS NOT NULL AND "bytes"=("manifest"->>'bytes')::bigint))
    AND ("state" NOT IN ('verified','checking','unavailable') OR ("bytes">0 AND "verifiedAt" IS NOT NULL)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "backup_submission" ON "PostgresBackups" ("ownerId","submissionId");--> statement-breakpoint
CREATE INDEX "volume_backups" ON "PostgresBackups" ("ownerId","volumeId","createdAt");--> statement-breakpoint
ALTER TABLE "PostgresBackups" ADD CONSTRAINT "PostgresBackups_projectId_Projects_id_fkey" FOREIGN KEY ("projectId") REFERENCES "Projects"("id");--> statement-breakpoint
ALTER TABLE "PostgresBackups" ADD CONSTRAINT "PostgresBackups_serviceId_ProjectServices_id_fkey" FOREIGN KEY ("serviceId") REFERENCES "ProjectServices"("id");--> statement-breakpoint
ALTER TABLE "PostgresBackups" ADD CONSTRAINT "PostgresBackups_uCGahpqpKGGG_fkey" FOREIGN KEY ("ownerId","requestId") REFERENCES "ResourceStarts"("ownerId","requestId");