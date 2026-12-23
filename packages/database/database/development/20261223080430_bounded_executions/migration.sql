ALTER TABLE "ResourceStarts" ADD COLUMN "execution" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "unique_execution" ON "ResourceStarts" (("execution"->>'executionId'));--> statement-breakpoint
CREATE UNIQUE INDEX "unique_volume" ON "ResourceStarts" (("execution"->>'volumeId'));--> statement-breakpoint
CREATE UNIQUE INDEX "unique_boot" ON "ResourceStarts" (("execution"->>'bootId'));--> statement-breakpoint
CREATE UNIQUE INDEX "unique_guest_credential" ON "ResourceStarts" (("execution"->>'credentialId'));--> statement-breakpoint
ALTER TABLE "ResourceStarts" ADD CONSTRAINT "execution_hold" CHECK ("execution" is null or (
      ("state" = 'recovery' and "execution"->>'state' in ('unknown','running')) or
      ("state" = 'released' and "execution"->>'state' in ('stopped','failed'))
    ));