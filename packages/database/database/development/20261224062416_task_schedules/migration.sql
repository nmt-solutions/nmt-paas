CREATE TABLE "TaskSchedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"ownerId" text NOT NULL,
	"requestId" uuid NOT NULL,
	"projectId" integer NOT NULL,
	"environmentId" uuid NOT NULL,
	"serviceId" uuid NOT NULL,
	"scope" text NOT NULL,
	"taskId" text NOT NULL,
	"payload" text NOT NULL,
	"intervalMinutes" integer NOT NULL,
	"createdAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"nextAt" timestamp with time zone NOT NULL,
	"lastSkipped" text,
	CONSTRAINT "schedule_interval" CHECK ("intervalMinutes" >= 1),
	CONSTRAINT "schedule_minute" CHECK (extract(second from "nextAt") = 0)
);
--> statement-breakpoint
ALTER TABLE "MonthlyComputeGrants" ADD COLUMN "restoredAt" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "TaskRuns" ADD COLUMN "scheduleId" uuid;--> statement-breakpoint
ALTER TABLE "TaskRuns" ADD COLUMN "scheduledFor" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "task_occurrence" ON "TaskRuns" ("scheduleId","scheduledFor") WHERE "scheduleId" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "schedule_request" ON "TaskSchedules" ("ownerId","requestId");--> statement-breakpoint
CREATE INDEX "schedule_due" ON "TaskSchedules" ("nextAt","id");--> statement-breakpoint
CREATE INDEX "service_schedules" ON "TaskSchedules" ("serviceId");--> statement-breakpoint
ALTER TABLE "TaskSchedules" ADD CONSTRAINT "TaskSchedules_projectId_Projects_id_fkey" FOREIGN KEY ("projectId") REFERENCES "Projects"("id");--> statement-breakpoint
ALTER TABLE "TaskSchedules" ADD CONSTRAINT "TaskSchedules_serviceId_ProjectServices_id_fkey" FOREIGN KEY ("serviceId") REFERENCES "ProjectServices"("id");--> statement-breakpoint
ALTER TABLE "TaskRuns" ADD CONSTRAINT "task_occurrence_time" CHECK (
      ("scheduleId" IS NULL) = ("scheduledFor" IS NULL)
      AND extract(second from "scheduledFor") = 0);
--> statement-breakpoint
-- All replicas use the database clock, including after blocking on a lock.
CREATE FUNCTION "scheduleTime"() RETURNS timestamptz
LANGUAGE sql VOLATILE AS $$ SELECT clock_timestamp() $$;
--> statement-breakpoint
-- Workers can be offline for an entire suspension. Record restoration at
-- the allowance boundary so a late poll cannot accept an earlier minute.
CREATE FUNCTION "markAllowanceRestored"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW."restoredAt" := "scheduleTime"();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "markAllowanceRestored" BEFORE UPDATE OF "includedMilliCuMs", "usedMilliCuMs"
  ON "MonthlyComputeGrants" FOR EACH ROW
  WHEN (OLD."usedMilliCuMs" >= OLD."includedMilliCuMs" AND NEW."usedMilliCuMs" < NEW."includedMilliCuMs")
  EXECUTE FUNCTION "markAllowanceRestored"();
