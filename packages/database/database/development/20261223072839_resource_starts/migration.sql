CREATE TABLE "NodeOccupancy" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"nodeId" uuid NOT NULL,
	"ownerId" text,
	"freePool" boolean DEFAULT false NOT NULL,
	"cpuMillicores" integer DEFAULT 0 NOT NULL,
	"memoryBytes" bigint DEFAULT 0 NOT NULL,
	"dataBytes" bigint DEFAULT 0 NOT NULL,
	"systemBytes" bigint DEFAULT 0 NOT NULL,
	"cacheBytes" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "occupied_capacity" CHECK ("cpuMillicores" >= 0 and "memoryBytes" >= 0 and
    "dataBytes" >= 0 and "systemBytes" >= 0 and "cacheBytes" >= 0),
	CONSTRAINT "retained_owner" CHECK ("ownerId" is not null or ("dataBytes" = 0 and not "freePool"))
);
--> statement-breakpoint
CREATE TABLE "ResourceStarts" (
	"ownerId" text,
	"requestId" uuid,
	"projectId" integer NOT NULL,
	"environmentId" uuid NOT NULL,
	"serviceId" uuid NOT NULL,
	"workload" text NOT NULL,
	"hardware" jsonb NOT NULL,
	"state" text NOT NULL,
	"reason" text,
	"createdAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"plan" text NOT NULL,
	"nodeId" uuid,
	"nodeRevision" integer,
	"allocation" jsonb,
	CONSTRAINT "ResourceStarts_pkey" PRIMARY KEY("ownerId","requestId"),
	CONSTRAINT "start_state" CHECK ("state" in ('waiting','reserved','expired','released','rejected','recovery')),
	CONSTRAINT "start_workload" CHECK ("workload" in ('frontend','backend','database','task-attempt','customer-hook-attempt','build','maintenance')),
	CONSTRAINT "start_plan" CHECK ("plan" in ('Free','Starter','Pro')),
	CONSTRAINT "reserved_hardware" CHECK ("state" not in ('reserved','recovery') or
      ("nodeId" is not null and "nodeRevision" is not null and "allocation" is not null))
);
--> statement-breakpoint
CREATE INDEX "occupancy_by_node" ON "NodeOccupancy" ("nodeId");--> statement-breakpoint
CREATE INDEX "occupancy_by_owner" ON "NodeOccupancy" ("ownerId");--> statement-breakpoint
CREATE INDEX "start_history" ON "ResourceStarts" ("serviceId","workload","createdAt");--> statement-breakpoint
CREATE INDEX "pending_starts" ON "ResourceStarts" ("deadline") WHERE "state" = 'waiting';--> statement-breakpoint
CREATE INDEX "node_reservations" ON "ResourceStarts" ("nodeId") WHERE "state" in ('reserved','recovery');--> statement-breakpoint
CREATE UNIQUE INDEX "active_start" ON "ResourceStarts" ("serviceId","workload") WHERE "state" in ('waiting','reserved','recovery');--> statement-breakpoint
ALTER TABLE "NodeOccupancy" ADD CONSTRAINT "NodeOccupancy_nodeId_WorkloadNodes_id_fkey" FOREIGN KEY ("nodeId") REFERENCES "WorkloadNodes"("id");--> statement-breakpoint
ALTER TABLE "NodeOccupancy" ADD CONSTRAINT "NodeOccupancy_ownerId_UserAccounts_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "UserAccounts"("ownerId");--> statement-breakpoint
ALTER TABLE "ResourceStarts" ADD CONSTRAINT "ResourceStarts_ownerId_UserAccounts_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "UserAccounts"("ownerId");--> statement-breakpoint
ALTER TABLE "ResourceStarts" ADD CONSTRAINT "ResourceStarts_projectId_Projects_id_fkey" FOREIGN KEY ("projectId") REFERENCES "Projects"("id");--> statement-breakpoint
ALTER TABLE "ResourceStarts" ADD CONSTRAINT "ResourceStarts_serviceId_ProjectServices_id_fkey" FOREIGN KEY ("serviceId") REFERENCES "ProjectServices"("id");--> statement-breakpoint
ALTER TABLE "ResourceStarts" ADD CONSTRAINT "ResourceStarts_nodeId_WorkloadNodes_id_fkey" FOREIGN KEY ("nodeId") REFERENCES "WorkloadNodes"("id");