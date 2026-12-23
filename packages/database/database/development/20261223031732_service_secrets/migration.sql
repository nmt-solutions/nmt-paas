CREATE TABLE "SecretAccessEvents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"actorId" text NOT NULL,
	"projectId" integer NOT NULL,
	"serviceId" uuid NOT NULL,
	"environmentId" uuid NOT NULL,
	"secretId" uuid,
	"version" integer,
	"keyVersion" integer,
	"action" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ServiceSecretVersions" (
	"secretId" uuid,
	"version" integer,
	"keyVersion" integer NOT NULL,
	"ciphertext" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ServiceSecretVersions_pkey" PRIMARY KEY("secretId","version"),
	CONSTRAINT "positive_secret_versions" CHECK ("version" > 0 AND "keyVersion" > 0)
);
--> statement-breakpoint
CREATE TABLE "ServiceSecrets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"ownerId" text NOT NULL,
	"projectId" integer NOT NULL,
	"serviceId" uuid NOT NULL,
	"environmentId" uuid NOT NULL,
	"name" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "service_secret_name" UNIQUE("serviceId","environmentId","name"),
	CONSTRAINT "positive_secret_version" CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE INDEX "secret_access_history" ON "SecretAccessEvents" ("secretId","createdAt");--> statement-breakpoint
ALTER TABLE "ServiceSecretVersions" ADD CONSTRAINT "ServiceSecretVersions_secretId_ServiceSecrets_id_fkey" FOREIGN KEY ("secretId") REFERENCES "ServiceSecrets"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ServiceSecrets" ADD CONSTRAINT "ServiceSecrets_projectId_Projects_id_fkey" FOREIGN KEY ("projectId") REFERENCES "Projects"("id");--> statement-breakpoint
ALTER TABLE "ServiceSecrets" ADD CONSTRAINT "ServiceSecrets_serviceId_ProjectServices_id_fkey" FOREIGN KEY ("serviceId") REFERENCES "ProjectServices"("id");