CREATE TABLE "ServiceBindings" (
	"ownerId" text NOT NULL,
	"projectId" integer NOT NULL,
	"environmentId" uuid NOT NULL,
	"sourceId" uuid,
	"targetId" uuid,
	"port" integer NOT NULL,
	"enabled" boolean NOT NULL,
	"version" integer NOT NULL,
	"verifiedAt" timestamp with time zone,
	CONSTRAINT "ServiceBindings_pkey" PRIMARY KEY("sourceId","targetId"),
	CONSTRAINT "distinct_services" CHECK ("sourceId" <> "targetId"),
	CONSTRAINT "private_port" CHECK ("port" in (8080, 5432)),
	CONSTRAINT "binding_version" CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE INDEX "bindings_by_project" ON "ServiceBindings" ("projectId");--> statement-breakpoint
ALTER TABLE "ServiceBindings" ADD CONSTRAINT "ServiceBindings_projectId_Projects_id_fkey" FOREIGN KEY ("projectId") REFERENCES "Projects"("id");--> statement-breakpoint
ALTER TABLE "ServiceBindings" ADD CONSTRAINT "ServiceBindings_sourceId_ProjectServices_id_fkey" FOREIGN KEY ("sourceId") REFERENCES "ProjectServices"("id");--> statement-breakpoint
ALTER TABLE "ServiceBindings" ADD CONSTRAINT "ServiceBindings_targetId_ProjectServices_id_fkey" FOREIGN KEY ("targetId") REFERENCES "ProjectServices"("id");