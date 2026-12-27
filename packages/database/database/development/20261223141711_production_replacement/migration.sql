DROP INDEX "active_start";--> statement-breakpoint
CREATE UNIQUE INDEX "active_start" ON "ResourceStarts" ("serviceId","workload",(coalesce("release"->>'slot','a'))) WHERE "state" in ('waiting','reserved','recovery');--> statement-breakpoint
CREATE UNIQUE INDEX "serving_release" ON "ResourceStarts" ("serviceId") WHERE "state" = 'recovery' and "execution"->>'production' in ('serving','verifying');--> statement-breakpoint
ALTER TABLE "ResourceStarts" ADD CONSTRAINT "production_slot" CHECK ("release"->>'slot' is null or (
      "workload" in ('frontend','backend') and "release"->>'slot' in ('a','b')
      and "release"->>'image' is not null
    ));