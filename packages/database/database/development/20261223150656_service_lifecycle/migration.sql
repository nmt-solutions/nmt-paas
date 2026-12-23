CREATE TABLE "ServiceOperations" (
	"ownerId" text,
	"operationId" uuid,
	"serviceId" uuid NOT NULL,
	"version" integer NOT NULL,
	"targetRequestId" uuid NOT NULL,
	"generation" integer NOT NULL,
	"action" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "ServiceOperations_pkey" PRIMARY KEY("ownerId","operationId"),
	CONSTRAINT "service_operation_action" CHECK ("action" in ('start','stop','restart')),
	CONSTRAINT "service_operation_generation" CHECK ("version" > 0 and "generation" > 0)
);
--> statement-breakpoint
DROP INDEX "unique_volume";--> statement-breakpoint
CREATE UNIQUE INDEX "active_volume" ON "ResourceStarts" (("execution"->>'volumeId')) WHERE "state" = 'recovery';--> statement-breakpoint
CREATE UNIQUE INDEX "service_operation_version" ON "ServiceOperations" ("serviceId","version");--> statement-breakpoint
ALTER TABLE "ServiceOperations" ADD CONSTRAINT "ServiceOperations_serviceId_ProjectServices_id_fkey" FOREIGN KEY ("serviceId") REFERENCES "ProjectServices"("id");--> statement-breakpoint
ALTER TABLE "ServiceOperations" ADD CONSTRAINT "ServiceOperations_I0dOARHldTge_fkey" FOREIGN KEY ("ownerId","targetRequestId") REFERENCES "ResourceStarts"("ownerId","requestId");