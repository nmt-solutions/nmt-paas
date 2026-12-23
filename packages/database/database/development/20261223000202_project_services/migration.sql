CREATE TYPE "ServiceKind" AS ENUM('frontend', 'backend', 'database', 'job');--> statement-breakpoint
CREATE TABLE "ProjectServices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"projectId" integer NOT NULL,
	"kind" "ServiceKind" NOT NULL,
	"name" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"createdBy" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "project_services_by_owner" ON "ProjectServices" ("projectId","createdBy");--> statement-breakpoint
CREATE UNIQUE INDEX "project_singleton_service" ON "ProjectServices" ("projectId","kind") WHERE "kind" <> 'job';--> statement-breakpoint
ALTER TABLE "ProjectServices" ADD CONSTRAINT "ProjectServices_projectId_Projects_id_fkey" FOREIGN KEY ("projectId") REFERENCES "Projects"("id");