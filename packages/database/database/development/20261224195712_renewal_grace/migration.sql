ALTER TABLE "MonthlyComputeGrants" ADD COLUMN "renewalState" text;--> statement-breakpoint
ALTER TABLE "MonthlyComputeGrants" ADD COLUMN "renewalPaymentId" text;--> statement-breakpoint
ALTER TABLE "MonthlyComputeGrants" ADD CONSTRAINT "MonthlyComputeGrants_renewalPaymentId_key" UNIQUE("renewalPaymentId");--> statement-breakpoint
CREATE INDEX "pending_renewal_grants" ON "MonthlyComputeGrants" ("monthStart","ownerId") WHERE "renewalState" = 'provisional';--> statement-breakpoint
ALTER TABLE "MonthlyComputeGrants" ADD CONSTRAINT "MonthlyComputeGrants_fRuNChCx3weV_fkey" FOREIGN KEY ("renewalPaymentId") REFERENCES "RenewalCharges"("paymentId");--> statement-breakpoint
ALTER TABLE "MonthlyComputeGrants" ADD CONSTRAINT "renewal_settlement" CHECK (("renewalState" is null or "renewalState" in ('provisional','fallback','settled'))
        and ("renewalState" is not distinct from 'settled') = ("renewalPaymentId" is not null));