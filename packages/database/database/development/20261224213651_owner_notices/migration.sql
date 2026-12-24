CREATE TABLE "NoticeInbox" (
	"eventId" text PRIMARY KEY,
	"digest" text NOT NULL,
	"noticeId" uuid NOT NULL,
	"providerId" uuid NOT NULL,
	"event" text NOT NULL,
	"occurredAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "OwnerNotices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"sequence" bigint GENERATED ALWAYS AS IDENTITY (sequence name "OwnerNotices_sequence_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ownerId" text NOT NULL,
	"event" text NOT NULL,
	"requestId" uuid,
	"allowance" text,
	"createdAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"dueAt" timestamp with time zone DEFAULT clock_timestamp(),
	"leaseId" uuid,
	"firstAttemptAt" timestamp with time zone,
	"recipientDigest" text,
	"messageDigest" text,
	"providerId" uuid UNIQUE,
	CONSTRAINT "notice_transition" UNIQUE("ownerId","event","requestId"),
	CONSTRAINT "notice_allowance" UNIQUE("ownerId","allowance"),
	CONSTRAINT "owner_notice_source" CHECK ((
   "event"='exhausted' and "requestId" is null and "allowance" is not null
 ) or (
   "event" in ('published','cutover','rollback','timedOut','failed') and "requestId" is not null and "allowance" is null
 )),
	CONSTRAINT "owner_mail_state" CHECK ("status" in ('pending','sending','accepted','unknown','review','failed','bounced','delivered')
   and ("dueAt" is not null) = ("status" in ('pending','sending','unknown'))
   and ("leaseId" is not null) = ("status" = 'sending')
   and ("status" in ('pending','failed') or "firstAttemptAt" is not null)
   and ("firstAttemptAt" is null) = ("recipientDigest" is null)
   and ("firstAttemptAt" is null) = ("messageDigest" is null)
   and ("status" not in ('accepted','delivered','bounced') or "providerId" is not null))
);
--> statement-breakpoint
CREATE INDEX "notice_receipts" ON "NoticeInbox" ("noticeId","providerId");--> statement-breakpoint
CREATE INDEX "owner_notice_history" ON "OwnerNotices" ("ownerId","sequence");--> statement-breakpoint
CREATE INDEX "due_owner_mail" ON "OwnerNotices" ("dueAt") WHERE "dueAt" is not null;--> statement-breakpoint
ALTER TABLE "NoticeInbox" ADD CONSTRAINT "NoticeInbox_noticeId_OwnerNotices_id_fkey" FOREIGN KEY ("noticeId") REFERENCES "OwnerNotices"("id");
--> statement-breakpoint
-- These review requests predate delivery. Keep their original identity and
-- ordering, including two transitions for the same production operation.
INSERT INTO "OwnerNotices" ("ownerId","requestId",event,"createdAt")
SELECT * FROM (
  SELECT "ownerId","releaseId",'published' AS event,"createdAt" FROM "JobReviewEmailOutbox"
  UNION ALL
  SELECT "ownerId","requestId",transition,"createdAt" FROM "ApiReviewEmailOutbox"
) reviews
ORDER BY "createdAt",event
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- The owner lock orders metering, extensions and grace settlement. Record the
-- first exhaustion of each grant or restoration, even with no console session.
CREATE FUNCTION "notifyComputeExhaustion"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."monthStart" = date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC')::date
     AND NOT EXISTS (
       SELECT 1 FROM "ComputeExtensions" e
       WHERE e."ownerId" = NEW."ownerId" AND e."monthStart" <= NEW."monthStart"
         AND e."expiresOn" > NEW."monthStart"
         AND e."spentMilliCuMs" < e."grantedMilliCuMs"
     ) THEN
    INSERT INTO "OwnerNotices" ("ownerId",event,"allowance")
    VALUES (NEW."ownerId",'exhausted',
      to_char(NEW."monthStart",'YYYY-MM') || '/' || coalesce(extract(epoch FROM NEW."restoredAt")::text,'initial'))
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "notifyComputeExhaustion"
  AFTER INSERT OR UPDATE OF "includedMilliCuMs", "usedMilliCuMs", "purchasedUsedMilliCuMs"
  ON "MonthlyComputeGrants" FOR EACH ROW
  WHEN (NEW."usedMilliCuMs" - NEW."purchasedUsedMilliCuMs" >= NEW."includedMilliCuMs")
  EXECUTE FUNCTION "notifyComputeExhaustion"();
