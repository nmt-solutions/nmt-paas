CREATE TABLE "PostgresHistory" (
	"volumeId" uuid PRIMARY KEY,
	"ownerId" text NOT NULL,
	"projectId" integer NOT NULL,
	"serviceId" uuid NOT NULL,
	"environmentId" uuid NOT NULL,
	"days" integer,
	"version" integer DEFAULT 0 NOT NULL,
	"failure" text,
	"requested" bigint,
	"checked" bigint,
	"checkedAt" bigint,
	"lastArchive" bigint,
	"executionId" uuid
);
--> statement-breakpoint
CREATE TABLE "PostgresWal" (
	"id" uuid PRIMARY KEY,
	"ownerId" text NOT NULL,
	"projectId" integer NOT NULL,
	"serviceId" uuid NOT NULL,
	"environmentId" uuid NOT NULL,
	"requestId" uuid NOT NULL,
	"executionId" uuid NOT NULL,
	"volumeId" uuid NOT NULL,
	"batch" jsonb NOT NULL,
	"manifest" jsonb NOT NULL,
	"state" text NOT NULL,
	"bytes" bigint NOT NULL,
	CONSTRAINT "wal_state" CHECK ("state" in ('writing','verified','unavailable','removing','failed')),
	CONSTRAINT "wal_reservation" CHECK ("bytes">0 AND "bytes"=("manifest"->>'bytes')::bigint)
);
--> statement-breakpoint
ALTER TABLE "PostgresBackups" ADD COLUMN "anchor" jsonb;--> statement-breakpoint
CREATE INDEX "volume_wal" ON "PostgresWal" ("ownerId","volumeId");--> statement-breakpoint
ALTER TABLE "PostgresHistory" ADD CONSTRAINT "PostgresHistory_projectId_Projects_id_fkey" FOREIGN KEY ("projectId") REFERENCES "Projects"("id");--> statement-breakpoint
ALTER TABLE "PostgresHistory" ADD CONSTRAINT "PostgresHistory_serviceId_ProjectServices_id_fkey" FOREIGN KEY ("serviceId") REFERENCES "ProjectServices"("id");--> statement-breakpoint
ALTER TABLE "PostgresWal" ADD CONSTRAINT "PostgresWal_projectId_Projects_id_fkey" FOREIGN KEY ("projectId") REFERENCES "Projects"("id");--> statement-breakpoint
ALTER TABLE "PostgresWal" ADD CONSTRAINT "PostgresWal_serviceId_ProjectServices_id_fkey" FOREIGN KEY ("serviceId") REFERENCES "ProjectServices"("id");--> statement-breakpoint
ALTER TABLE "PostgresWal" ADD CONSTRAINT "PostgresWal_3zOa4zVi6dCd_fkey" FOREIGN KEY ("ownerId","requestId") REFERENCES "ResourceStarts"("ownerId","requestId");