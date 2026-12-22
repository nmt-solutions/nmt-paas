CREATE TABLE "ServiceClientCredentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"ownerId" text NOT NULL,
	"projectId" integer NOT NULL,
	"serviceId" integer NOT NULL,
	"environment" "AppEnv" NOT NULL,
	"operation" text NOT NULL,
	"verifier" text NOT NULL,
	"issuedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"rotatedAt" timestamp with time zone,
	"expiresAt" timestamp with time zone NOT NULL,
	"lastUsedAt" timestamp with time zone,
	"revokedAt" timestamp with time zone,
	CONSTRAINT "client_scope" UNIQUE("serviceId","projectId","ownerId","environment","operation"),
	CONSTRAINT "client_environment" CHECK ("environment" = 'production'),
	CONSTRAINT "client_operation" CHECK ("operation" = 'status'),
	CONSTRAINT "client_verifier" CHECK ("verifier" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "client_lifetime" CHECK ("expiresAt" > "issuedAt" AND "expiresAt" <= "issuedAt" + interval '720 hours')
);
--> statement-breakpoint
ALTER TABLE "ServiceClientCredentials" ADD CONSTRAINT "ServiceClientCredentials_projectId_Projects_id_fkey" FOREIGN KEY ("projectId") REFERENCES "Projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ServiceClientCredentials" ADD CONSTRAINT "ServiceClientCredentials_serviceId_Apps_id_fkey" FOREIGN KEY ("serviceId") REFERENCES "Apps"("id") ON DELETE CASCADE;