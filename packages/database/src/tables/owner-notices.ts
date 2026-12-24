import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

// This identity belongs to the owner and the committed transition. Neither
// a new delivery attempt nor a new email address creates another notice.
export const OwnerNotices = pgTable(
  "OwnerNotices",
  {
    id: uuid().primaryKey().defaultRandom(),
    sequence: bigint({ mode: "bigint" }).generatedAlwaysAsIdentity(),
    ownerId: text().notNull(),
    event: text({
      enum: [
        "published",
        "cutover",
        "rollback",
        "timedOut",
        "failed",
        "exhausted",
      ],
    }).notNull(),
    requestId: uuid(),
    allowance: text(),
    createdAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    status: text({
      enum: [
        "pending",
        "sending",
        "accepted",
        "unknown",
        "review",
        "failed",
        "bounced",
        "delivered",
      ],
    })
      .notNull()
      .default("pending"),
    dueAt: timestamp({ withTimezone: true }).default(sql`clock_timestamp()`),
    leaseId: uuid(),
    firstAttemptAt: timestamp({ withTimezone: true }),
    recipientDigest: text(),
    messageDigest: text(),
    providerId: uuid().unique(),
  },
  (notice) => [
    unique("notice_transition").on(
      notice.ownerId,
      notice.event,
      notice.requestId,
    ),
    unique("notice_allowance").on(notice.ownerId, notice.allowance),
    index("owner_notice_history").on(notice.ownerId, notice.sequence),
    index("due_owner_mail")
      .on(notice.dueAt)
      .where(sql`${notice.dueAt} is not null`),
    check(
      "owner_notice_source",
      sql`(
   ${notice.event}='exhausted' and ${notice.requestId} is null and ${notice.allowance} is not null
 ) or (
   ${notice.event} in ('published','cutover','rollback','timedOut','failed') and ${notice.requestId} is not null and ${notice.allowance} is null
 )`,
    ),
    check(
      "owner_mail_state",
      sql`${notice.status} in ('pending','sending','accepted','unknown','review','failed','bounced','delivered')
   and (${notice.dueAt} is not null) = (${notice.status} in ('pending','sending','unknown'))
   and (${notice.leaseId} is not null) = (${notice.status} = 'sending')
   and (${notice.status} in ('pending','failed') or ${notice.firstAttemptAt} is not null)
   and (${notice.firstAttemptAt} is null) = (${notice.recipientDigest} is null)
   and (${notice.firstAttemptAt} is null) = (${notice.messageDigest} is null)
   and (${notice.status} not in ('accepted','delivered','bounced') or ${notice.providerId} is not null)`,
    ),
  ],
);

export const NoticeInbox = pgTable(
  "NoticeInbox",
  {
    eventId: text().primaryKey(),
    digest: text().notNull(),
    noticeId: uuid()
      .notNull()
      .references(() => OwnerNotices.id),
    providerId: uuid().notNull(),
    event: text({
      enum: ["email.sent", "email.delivered", "email.bounced", "email.failed"],
    }).notNull(),
    occurredAt: timestamp({ withTimezone: true }).notNull(),
  },
  (receipt) => [
    index("notice_receipts").on(receipt.noticeId, receipt.providerId),
  ],
);
