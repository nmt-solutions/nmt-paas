CREATE TABLE "FrontendConfiguration" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"ownerId" text NOT NULL,
	"projectId" integer NOT NULL,
	"serviceId" uuid NOT NULL,
	"environmentId" uuid NOT NULL,
	"name" text NOT NULL,
	"value" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "frontend_configuration_name" UNIQUE("serviceId","environmentId","name"),
	CONSTRAINT "positive_configuration_version" CHECK ("version" > 0)
);
--> statement-breakpoint
ALTER TABLE "SecretAccessEvents" ADD COLUMN "consumer" text;--> statement-breakpoint
ALTER TABLE "ServiceSecretVersions" ADD COLUMN "consumer" text;--> statement-breakpoint
ALTER TABLE "FrontendConfiguration" ADD CONSTRAINT "FrontendConfiguration_projectId_Projects_id_fkey" FOREIGN KEY ("projectId") REFERENCES "Projects"("id");--> statement-breakpoint
ALTER TABLE "FrontendConfiguration" ADD CONSTRAINT "FrontendConfiguration_serviceId_ProjectServices_id_fkey" FOREIGN KEY ("serviceId") REFERENCES "ProjectServices"("id");--> statement-breakpoint
ALTER TABLE "ServiceSecretVersions" ADD CONSTRAINT "private_consumer" CHECK ("consumer" IN ('build', 'runtime', 'job'));