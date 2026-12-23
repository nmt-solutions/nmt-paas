ALTER TABLE "ServiceOperations" ADD COLUMN "resizeHardware" jsonb;--> statement-breakpoint
ALTER TABLE "ServiceOperations" DROP CONSTRAINT "service_operation_action", ADD CONSTRAINT "service_operation_action" CHECK (("action" in ('start','stop','restart') and "resizeHardware" is null)
        or ("action" = 'resize' and "resizeHardware" is not null));