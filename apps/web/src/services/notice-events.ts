import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, sql } from "@repo/database/drizzle-orm";
import {
  NoticeInbox as inbox,
  OwnerNotices as notices,
} from "@repo/database/schema";
import { digest, emailScope, mailbox, signingSecret } from "./resend";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
class InvalidReceipt extends Schema.TaggedError<InvalidReceipt>()(
  "InvalidReceipt",
  { status: Schema.Int },
) {}

const uuid = Schema.String.check(Schema.isUUID());
const event = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literals([
      "email.sent",
      "email.delivered",
      "email.bounced",
      "email.failed",
    ]),
    created_at: Schema.DateTimeUtcFromString,
    data: Schema.Struct({
      email_id: uuid,
      from: mailbox,
      to: Schema.Tuple([mailbox]),
      tags: Schema.Struct({ notice: uuid }),
    }),
  }),
);

async function rawBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new InvalidReceipt({ status: 400 });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks);
      size += value.byteLength;
      if (size > 65536) throw new InvalidReceipt({ status: 413 });
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
}

function verifiedEventId(
  headers: Headers,
  body: Buffer,
  secret: Buffer,
  now: number,
) {
  const id = headers.get("svix-id");
  const timestamp = headers.get("svix-timestamp");
  const signatures = headers.get("svix-signature");
  if (
    !id ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
    !timestamp ||
    !/^\d{1,12}$/.test(timestamp) ||
    !signatures ||
    Math.abs(Number(timestamp) - now) > 300
  )
    return;
  const expected = createHmac("sha256", secret)
    .update(id + "." + timestamp + ".")
    .update(body)
    .digest();
  for (const entry of signatures.split(" ")) {
    if (!/^v1,[A-Za-z0-9+/]{43}=$/.test(entry)) continue;
    const provided = Buffer.from(entry.slice(3), "base64");
    if (
      provided.length === expected.length &&
      timingSafeEqual(provided, expected)
    )
      return id;
  }
}

// Called under the notice lock. A webhook may precede the POST reply, or
// outlive the entire idempotency window. Never downgrade a known bounce.
export async function reconcileReceipts(tx: Tx, id: string) {
  const [notice] = await tx
    .select({ providerId: notices.providerId })
    .from(notices)
    .where(eq(notices.id, id))
    .for("update");
  if (!notice) return false;
  const matches = await tx
    .select({
      providerId: inbox.providerId,
      bounced: sql<boolean>`bool_or(${inbox.event}='email.bounced')`,
      failed: sql<boolean>`bool_or(${inbox.event}='email.failed')`,
      delivered: sql<boolean>`bool_or(${inbox.event}='email.delivered')`,
    })
    .from(inbox)
    .where(
      and(
        eq(inbox.noticeId, id),
        notice.providerId ? eq(inbox.providerId, notice.providerId) : undefined,
      ),
    )
    .groupBy(inbox.providerId)
    .limit(2);
  const [receipt] = matches;
  if (!receipt) return false;
  let status: typeof notices.$inferSelect.status = "accepted";
  if (matches.length > 1) {
    status = "review";
  } else if (receipt.bounced) {
    status = "bounced";
  } else if (receipt.failed) {
    status = "failed";
  } else if (receipt.delivered) {
    status = "delivered";
  }
  await tx
    .update(notices)
    .set({
      status,
      providerId: matches.length === 1 ? receipt.providerId : null,
      dueAt: null,
      leaseId: null,
    })
    .where(eq(notices.id, id));
  return true;
}

export const acceptNoticeEvent = Effect.fn("acceptNoticeEvent")(
  function* (request: Request) {
    const scope = emailScope();
    const secret = signingSecret();
    if (!scope || !secret) return 503;
    const bytes = yield* Effect.tryPromise({
      try: () => rawBody(request),
      catch: (cause) =>
        cause instanceof InvalidReceipt
          ? cause
          : new InvalidReceipt({ status: 400 }),
    });
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const eventId = verifiedEventId(
      request.headers,
      bytes,
      secret,
      Math.floor(now / 1000),
    );
    if (!eventId) return 401;
    const receipt = yield* Schema.decodeUnknownEffect(event)(
      bytes.toString("utf8"),
    ).pipe(Effect.mapError(() => new InvalidReceipt({ status: 400 })));
    const {
      email_id: providerId,
      tags: { notice: id },
      from,
      to,
    } = receipt.data;
    const occurredAt = DateTime.toDateUtc(receipt.created_at);
    if (from !== scope.sender || occurredAt.getTime() > now + 300000)
      return 204;
    const hash = digest(bytes);
    return yield* Effect.tryPromise({
      try: () =>
        database.transaction(async (tx) => {
          const [notice] = await tx
            .select()
            .from(notices)
            .where(eq(notices.id, id))
            .for("update");
          if (
            !notice?.firstAttemptAt ||
            notice.recipientDigest !== digest(id + "/" + to[0]) ||
            (notice.providerId && notice.providerId !== providerId) ||
            occurredAt.getTime() < notice.firstAttemptAt.getTime() - 300000
          )
            return 204;
          if (!notice.providerId) {
            const [bound] = await tx
              .select({ id: notices.id })
              .from(notices)
              .where(eq(notices.providerId, providerId));
            if (bound) return 204;
          }
          const [saved] = await tx
            .insert(inbox)
            .values({
              eventId,
              digest: hash,
              noticeId: id,
              providerId,
              event: receipt.type,
              occurredAt,
            })
            .onConflictDoNothing()
            .returning({ id: inbox.eventId });
          if (!saved) {
            const [prior] = await tx
              .select({ digest: inbox.digest })
              .from(inbox)
              .where(eq(inbox.eventId, eventId));
            return prior?.digest === hash ? 200 : 409;
          }
          // Let a live attempt bind the provider ID first. If it crashes the
          // next worker drains this inbox before considering another POST.
          if (notice.status !== "sending") await reconcileReceipts(tx, id);
          return 200;
        }),
      catch: () => new InvalidReceipt({ status: 503 }),
    });
  },
  Effect.catch((error) => Effect.succeed(error.status)),
);
