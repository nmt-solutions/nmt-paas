CREATE TABLE "WorkloadNodeAdmins" (
	"nodeId" uuid,
	"userId" text,
	"grantedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "WorkloadNodeAdmins_pkey" PRIMARY KEY("nodeId","userId")
);
--> statement-breakpoint
ALTER TABLE "WorkloadNodeAdmins" ADD CONSTRAINT "WorkloadNodeAdmins_nodeId_WorkloadNodes_id_fkey" FOREIGN KEY ("nodeId") REFERENCES "WorkloadNodes"("id");
--> statement-breakpoint
-- Only the inventory administrator can change assignments. The console
-- must not inherit its usual write permissions on this table.
REVOKE ALL ON "WorkloadNodeAdmins" FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nmt_console') THEN
    REVOKE ALL ON "WorkloadNodeAdmins" FROM nmt_console;
    GRANT SELECT ON "WorkloadNodeAdmins" TO nmt_console;
  END IF;
END
$$;
