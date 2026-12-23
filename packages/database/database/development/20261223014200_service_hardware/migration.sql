ALTER TABLE "ProjectServices" ADD COLUMN "hardware" jsonb;--> statement-breakpoint
ALTER TABLE "ProjectServices" ADD COLUMN "hookHardware" jsonb;--> statement-breakpoint
CREATE INDEX "project_services_creation_rate" ON "ProjectServices" ("createdBy","createdAt");--> statement-breakpoint
CREATE INDEX "apps_creation_rate" ON "Apps" ("createdBy","createdAt");--> statement-breakpoint
ALTER TABLE "ProjectServices" ADD CONSTRAINT "only_job_services_have_hooks" CHECK ("kind" = 'job' OR "hookHardware" IS NULL);--> statement-breakpoint
ALTER TABLE "UserAccounts" DROP CONSTRAINT "known_plan", ADD CONSTRAINT "known_plan" CHECK ("plan" IN ('Free', 'Starter', 'Pro'));