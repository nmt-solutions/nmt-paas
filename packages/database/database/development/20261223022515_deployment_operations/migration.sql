ALTER TABLE "Apps" ADD COLUMN "desiredGeneration" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "Deployments" ADD COLUMN "generation" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "Deployments" ADD COLUMN "executionComplete" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "Deployments_app_generation" ON "Deployments" ("appId","generation") WHERE "generation" > 0;