CREATE TABLE "NodeOperations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"targetId" uuid NOT NULL,
	"runtimeId" text NOT NULL,
	"revision" integer NOT NULL,
	"operatorId" text NOT NULL,
	"action" text NOT NULL,
	"state" text DEFAULT 'unknown' NOT NULL,
	"startedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"finishedAt" timestamp with time zone,
	CONSTRAINT "NodeOperations_runtime_revision" UNIQUE("targetId","runtimeId","revision")
);
--> statement-breakpoint
ALTER TABLE "NodeOperations" ADD CONSTRAINT "NodeOperations_targetId_DisposableTargets_id_fkey" FOREIGN KEY ("targetId") REFERENCES "DisposableTargets"("id");