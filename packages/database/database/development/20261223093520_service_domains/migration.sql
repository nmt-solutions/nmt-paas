CREATE TABLE "DomainNames" (
	"domain" text PRIMARY KEY,
	"appDomainId" integer UNIQUE,
	"serviceDomainId" uuid UNIQUE,
	"verifiedAt" timestamp with time zone,
	CONSTRAINT "domain_assignment" CHECK (num_nonnulls("appDomainId", "serviceDomainId") = 1 and ("verifiedAt" is null) = ("serviceDomainId" is null)),
	CONSTRAINT "canonical_domain" CHECK ("domain" = lower(rtrim("domain", '.')))
);
--> statement-breakpoint
CREATE TABLE "ServiceDomains" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"ownerId" text NOT NULL,
	"projectId" integer NOT NULL,
	"serviceId" uuid NOT NULL,
	"environmentId" uuid NOT NULL,
	"domain" text NOT NULL,
	"attempt" uuid,
	"failure" text,
	CONSTRAINT "service_domain_request" UNIQUE("serviceId","domain")
);
--> statement-breakpoint
CREATE INDEX "domains_by_project" ON "ServiceDomains" ("projectId");--> statement-breakpoint
ALTER TABLE "DomainNames" ADD CONSTRAINT "DomainNames_appDomainId_AppDomains_id_fkey" FOREIGN KEY ("appDomainId") REFERENCES "AppDomains"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "DomainNames" ADD CONSTRAINT "DomainNames_serviceDomainId_ServiceDomains_id_fkey" FOREIGN KEY ("serviceDomainId") REFERENCES "ServiceDomains"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ServiceDomains" ADD CONSTRAINT "ServiceDomains_projectId_Projects_id_fkey" FOREIGN KEY ("projectId") REFERENCES "Projects"("id");--> statement-breakpoint
ALTER TABLE "ServiceDomains" ADD CONSTRAINT "ServiceDomains_serviceId_ProjectServices_id_fkey" FOREIGN KEY ("serviceId") REFERENCES "ProjectServices"("id");
--> statement-breakpoint
-- Import and verification can race in different projects. Use the same
-- unique key for both, including inactive apps still awaiting cleanup.
INSERT INTO "DomainNames" (domain, "appDomainId")
SELECT lower(rtrim(domain, '.')), id FROM "AppDomains";
--> statement-breakpoint
CREATE FUNCTION "reserveImportedDomain"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "DomainNames" (domain, "appDomainId")
  VALUES (lower(rtrim(NEW.domain, '.')), NEW.id)
  ON CONFLICT ("appDomainId") DO UPDATE SET domain = EXCLUDED.domain;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "reserveImportedDomain" AFTER INSERT OR UPDATE OF domain ON "AppDomains"
FOR EACH ROW EXECUTE FUNCTION "reserveImportedDomain"();
--> statement-breakpoint
-- The unique key may have waited for initialization to remove a name.
-- Check the resulting cleanup report before allowing it to be reused.
CREATE FUNCTION "checkDomainFence"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "TargetInitializations" t,
      jsonb_array_elements_text(t.report->'domains') AS reserved(name)
    WHERE t."completedAt" IS NULL AND lower(rtrim(reserved.name, '.')) = NEW.domain
  ) THEN
    RAISE EXCEPTION 'Domain fenced by target initialization' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "protectDomainIdentity" AFTER INSERT OR UPDATE OF domain ON "DomainNames"
FOR EACH ROW EXECUTE FUNCTION "checkDomainFence"();
