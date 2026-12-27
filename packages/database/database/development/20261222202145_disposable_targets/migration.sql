CREATE TABLE "DisposableTargets" (
	"id" uuid PRIMARY KEY,
	"databaseName" text NOT NULL,
	"clusterId" text NOT NULL,
	"hostId" text NOT NULL,
	"projectId" integer NOT NULL UNIQUE,
	"ownerId" text NOT NULL,
	"inventory" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "TargetInitializations" (
	"targetId" uuid PRIMARY KEY,
	"operatorId" text NOT NULL,
	"startedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"report" jsonb NOT NULL,
	"completedAt" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "TargetInitializations" ADD CONSTRAINT "TargetInitializations_targetId_DisposableTargets_id_fkey" FOREIGN KEY ("targetId") REFERENCES "DisposableTargets"("id");
--> statement-breakpoint
-- Old queue deliveries carry numeric IDs. Never let an explicit insert or
-- a rewound sequence reassign one. Keep domains reserved until the host
-- confirms all old runtimes are gone. Check AFTER the unique index has
-- resolved any conflict with a concurrently retiring record.
CREATE FUNCTION "checkInitializationFence"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  fence jsonb;
  pending_only boolean := false;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'Projects' THEN
      fence := jsonb_build_object('approval', jsonb_build_object('projectId', NEW.id));
    WHEN 'Apps' THEN
      fence := jsonb_build_object('approval', jsonb_build_object('inventory',
        jsonb_build_object('apps', jsonb_build_array(jsonb_build_object('id', NEW.id)))));
    WHEN 'Deployments' THEN
      fence := jsonb_build_object('approval', jsonb_build_object('inventory',
        jsonb_build_object('apps', jsonb_build_array(jsonb_build_object('deployments', jsonb_build_array(NEW.id))))));
    WHEN 'DeploymentDispatches' THEN
      fence := jsonb_build_object('approval', jsonb_build_object('ownerId', NEW."userId"),
        'submissions', jsonb_build_array(NEW."submissionId"));
    WHEN 'AppDomains' THEN
      fence := jsonb_build_object('domains', jsonb_build_array(NEW.domain));
      pending_only := true;
  END CASE;

  IF EXISTS (
    SELECT 1 FROM "TargetInitializations"
    WHERE report @> fence AND (NOT pending_only OR "completedAt" IS NULL)
  ) THEN
    RAISE EXCEPTION 'Identity fenced by target initialization' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "protectProjectIdentity" AFTER INSERT OR UPDATE OF id ON "Projects"
FOR EACH ROW EXECUTE FUNCTION "checkInitializationFence"();
--> statement-breakpoint
CREATE TRIGGER "protectAppIdentity" AFTER INSERT OR UPDATE OF id ON "Apps"
FOR EACH ROW EXECUTE FUNCTION "checkInitializationFence"();
--> statement-breakpoint
CREATE TRIGGER "protectDeploymentIdentity" AFTER INSERT OR UPDATE OF id ON "Deployments"
FOR EACH ROW EXECUTE FUNCTION "checkInitializationFence"();
--> statement-breakpoint
CREATE TRIGGER "protectSubmissionIdentity" AFTER INSERT OR UPDATE OF "userId", "submissionId" ON "DeploymentDispatches"
FOR EACH ROW EXECUTE FUNCTION "checkInitializationFence"();
--> statement-breakpoint
CREATE TRIGGER "reserveUnconfirmedDomain" AFTER INSERT OR UPDATE OF domain ON "AppDomains"
FOR EACH ROW EXECUTE FUNCTION "checkInitializationFence"();

--> statement-breakpoint
-- An open confirmation dialog must never turn into approval of new resources.
CREATE FUNCTION "rejectTargetEdit"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Disposable target approvals are immutable';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "protectTargetApproval" BEFORE UPDATE ON "DisposableTargets"
FOR EACH ROW EXECUTE FUNCTION "rejectTargetEdit"();
