CREATE TABLE "ExecutionUsage" (
	"executionId" uuid PRIMARY KEY,
	"ownerId" text NOT NULL,
	"monthStart" date NOT NULL,
	"projectId" integer NOT NULL,
	"serviceId" uuid NOT NULL,
	"workload" text NOT NULL,
	"milliCu" integer NOT NULL,
	"runningMs" bigint NOT NULL,
	CONSTRAINT "positive_compute" CHECK ("milliCu" > 0 and "runningMs" > 0),
	CONSTRAINT "metered_workload" CHECK ("workload" in ('frontend','backend','database','build','task-attempt','customer-hook-attempt'))
);
--> statement-breakpoint
CREATE INDEX "monthly_usage" ON "ExecutionUsage" ("ownerId","monthStart");--> statement-breakpoint
ALTER TABLE "ExecutionUsage" ADD CONSTRAINT "ExecutionUsage_1lxlYt3AoRLf_fkey" FOREIGN KEY ("ownerId","monthStart") REFERENCES "MonthlyComputeGrants"("ownerId","monthStart");