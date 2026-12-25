ALTER TABLE "ExistingHosts" ADD COLUMN "maasControllerId" text;--> statement-breakpoint
ALTER TABLE "ExistingHosts" ADD COLUMN "maasSystemId" text;--> statement-breakpoint
ALTER TABLE "ExistingHosts" ADD COLUMN "maasHardwareUuid" uuid;--> statement-breakpoint
ALTER TABLE "ExistingHosts" ADD COLUMN "maasDiskSerial" text;--> statement-breakpoint
ALTER TABLE "ProvisioningOperations" ADD COLUMN "maasStage" text;--> statement-breakpoint
ALTER TABLE "ProvisioningOperations" ADD COLUMN "maasBlocked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ProvisioningOperations" ADD COLUMN "maasCommandId" uuid;--> statement-breakpoint
ALTER TABLE "ExistingHosts" ADD CONSTRAINT "ExistingHosts_maasControllerId_maasSystemId_unique" UNIQUE("maasControllerId","maasSystemId");--> statement-breakpoint
ALTER TABLE "ExistingHosts" ADD CONSTRAINT "ExistingHosts_maasHardwareUuid_key" UNIQUE("maasHardwareUuid");--> statement-breakpoint
ALTER TABLE "ExistingHosts" ADD CONSTRAINT "ExistingHosts_maasDiskSerial_key" UNIQUE("maasDiskSerial");--> statement-breakpoint
ALTER TABLE "ExistingHosts" ADD CONSTRAINT "maas_identity" CHECK (
      num_nonnulls("maasControllerId", "maasSystemId", "maasHardwareUuid", "maasDiskSerial") = 0
      or (
        num_nonnulls("maasControllerId", "maasSystemId", "maasHardwareUuid", "maasDiskSerial") = 4
        and "maasControllerId" ~ '^[a-z0-9]{6}$'
        and "maasSystemId" ~ '^[a-z0-9]{6}$'
        and "maasSystemId" not in ("maasControllerId", 'dxhy4x', 'rebrww')
        and "maasDiskSerial" ~ '^[A-Za-z0-9._-]{1,128}$'
      )
    );--> statement-breakpoint
ALTER TABLE "ProvisioningOperations" ADD CONSTRAINT "maas_stage" CHECK (
      ("maasStage" is null and "maasCommandId" is null)
      or ("maasStage" is not null and "maasCommandId" is not null
        and "maasStage" in ('allocating','deploying','installing','deployed')
        and "state" in ('uncertain','enrolled')
        and not "cleanupRequested"
        and ("state" <> 'enrolled' or "maasStage" = 'deployed'))
    );
--> statement-breakpoint
-- Protect the last intent across takeovers. Older provisioners know only
-- the manager protocol and cannot enroll or clean up a MAAS approval.
CREATE FUNCTION protect_maas_progress() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "ExistingHosts"
    WHERE "hostId" = OLD."hostId" AND "maasControllerId" IS NOT NULL
  ) THEN
    IF NEW."maasStage" IS NOT NULL THEN
      RAISE EXCEPTION 'MAAS approval required';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."cleanupRequested" OR NEW.state = 'cleaned'
    OR (NEW.state = 'enrolled' AND OLD."maasStage" IS DISTINCT FROM 'deployed')
    OR (OLD."maasStage" IS DISTINCT FROM NEW."maasStage" AND NOT COALESCE(
      CASE COALESCE(OLD."maasStage", 'planned')
        WHEN 'planned' THEN NEW."maasStage" = 'allocating'
        WHEN 'allocating' THEN NEW."maasStage" = 'deploying'
        WHEN 'deploying' THEN NEW."maasStage" IN ('installing','deployed')
        WHEN 'installing' THEN NEW."maasStage" = 'deployed'
        ELSE FALSE
      END, FALSE
    )) THEN
    RAISE EXCEPTION 'Invalid MAAS operation transition';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER protect_maas_progress BEFORE UPDATE ON "ProvisioningOperations"
  FOR EACH ROW EXECUTE FUNCTION protect_maas_progress();
