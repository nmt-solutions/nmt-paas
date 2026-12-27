ALTER TABLE "ProjectServices" ADD COLUMN "source" jsonb;--> statement-breakpoint
ALTER TABLE "Projects" ADD COLUMN "productionEnvironmentId" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "Projects" ADD CONSTRAINT "Projects_productionEnvironmentId_key" UNIQUE("productionEnvironmentId");--> statement-breakpoint
ALTER TABLE "ProjectServices" ADD CONSTRAINT "project_code_service_source" CHECK ("kind" <> 'database' OR "source" IS NULL);