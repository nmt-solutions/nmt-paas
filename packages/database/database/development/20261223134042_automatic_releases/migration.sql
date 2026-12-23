ALTER TABLE "ProjectServices" ADD COLUMN "lastPushId" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "queued_push" ON "ResourceStarts" ("serviceId") WHERE "state" = 'queued';--> statement-breakpoint
ALTER TABLE "ResourceStarts" ADD CONSTRAINT "unissued_push" CHECK ("state" <> 'queued' or (
        "workload" = 'build' and "release"->'push' is not null and
        "execution" is null and "nodeId" is null and "allocation" is null
      ));--> statement-breakpoint
ALTER TABLE "ResourceStarts" DROP CONSTRAINT "start_state", ADD CONSTRAINT "start_state" CHECK ("state" in ('queued','waiting','reserved','expired','released','rejected','recovery'));