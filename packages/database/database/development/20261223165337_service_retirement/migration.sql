ALTER TABLE "ProjectServices" ADD COLUMN "retirement" jsonb;--> statement-breakpoint
DROP INDEX "project_singleton_service";--> statement-breakpoint
CREATE UNIQUE INDEX "project_singleton_service" ON "ProjectServices" ("projectId","kind") WHERE "kind" <> 'job' and (
        "retirement" is null or jsonb_array_length("retirement"->'pending') > 0
      );