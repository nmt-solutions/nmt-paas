import "server-only";
import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, sql } from "@repo/database/drizzle-orm";
import { OwnerNotices as notices } from "@repo/database/schema";
import { identityRequest, workos } from "./console-session";
import {
  NoticesUnavailable,
  visibleNotices,
  type Notice,
} from "./owner-notices";
import {
  digest,
  emailScope,
  mailbox,
  sendEmail,
  signingSecret,
} from "./resend";
import { catalog } from "./platform-catalog";
import { reconcileReceipts } from "./notice-events";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Candidate = Pick<typeof notices.$inferSelect, "id" | "ownerId">;

function store<A>(apply: (tx: Tx) => Promise<A>) {
  return Effect.tryPromise({
    try: () => database.transaction(apply),
    catch: () => new NoticesUnavailable(),
  });
}

function message(item: Notice, from: string, to: string, link: string) {
  // No service names, logs, payloads or customer-supplied links leave the
  // console. A link requires fresh authentication and never reviews a hold.
  const subject = item.held.length
    ? "Review job compatibility"
    : {
        published: "Job release published",
        cutover: "New production release",
        rollback: "Production rolled back",
        timedOut: "Service readiness timed out",
        failed: "Service rollback failed",
        exhausted: "Compute allowance used up",
      }[item.event];
  const versions = item.held
    .map((job) => `Version ${job.version} · ${job.releaseId}`)
    .join("\n");
  const summary = versions
    ? "Check compatibility before resuming held work.\n" + versions
    : subject + ".";
  return JSON.stringify({
    from,
    to: [to],
    subject,
    text: summary + "\n\nOpen Account to see details.\n" + link,
    tags: [{ name: "notice", value: item.id }],
  });
}

// Leave enough time for the bounded HTTP request even at the end of the
// provider window. The first attempt is immutable across leases and restarts.
const canRetry = sql`${notices.firstAttemptAt} is null or clock_timestamp()+interval '1 minute' <
  ${notices.firstAttemptAt} + make_interval(hours=>${catalog.providers.email.providerIdempotencyWindowHours}::int)`;

const dispatch = Effect.fn("dispatchNotice")(function* (
  candidate: Candidate,
  sender: string,
  key: string,
  link: string,
) {
  const { id, ownerId } = candidate;
  const user = yield* identityRequest(() =>
    workos().userManagement.getUser(ownerId),
  ).pipe(Effect.catch(() => Effect.succeed(null)));
  const recipient =
    user?.id === ownerId &&
    user.emailVerified === true &&
    Schema.is(mailbox)(user.email)
      ? user.email
      : null;
  const claim = yield* store(async (tx) => {
    const where = and(eq(notices.id, id), eq(notices.ownerId, ownerId));
    const [item] = await tx
      .select({
        attempted: notices.firstAttemptAt,
        fingerprint: notices.messageDigest,
        safe: sql<boolean>`(${canRetry})`,
      })
      .from(notices)
      .where(and(where, sql`${notices.dueAt} <= clock_timestamp()`))
      .for("update", { skipLocked: true });
    if (!item) return;
    if (item.attempted && (await reconcileReceipts(tx, id))) return;
    const current = await tx.execute<Notice>(
      sql`${visibleNotices} and n.id=${id} and n."ownerId"=${ownerId}`,
    );
    const notice = current.rows[0];
    if (user === null && item.safe && notice) {
      await tx
        .update(notices)
        .set({ dueAt: sql`clock_timestamp()+interval '1 minute'` })
        .where(where);
      return;
    }
    const body =
      recipient && notice ? message(notice, sender, recipient, link) : null;
    // A different credential may belong to a separate idempotency scope.
    const fingerprint = body && digest(digest(key) + "/" + body);
    if (
      !body ||
      !item.safe ||
      (item.fingerprint && item.fingerprint !== fingerprint)
    ) {
      await tx
        .update(notices)
        .set({
          status: item.attempted ? "review" : "failed",
          dueAt: null,
          leaseId: null,
        })
        .where(where);
      return;
    }
    const leaseId = randomUUID();
    await tx
      .update(notices)
      .set({
        status: "sending",
        leaseId,
        firstAttemptAt: sql`coalesce(${notices.firstAttemptAt},clock_timestamp())`,
        messageDigest: fingerprint,
        recipientDigest: digest(id + "/" + recipient),
        dueAt: sql`clock_timestamp()+interval '1 minute'`,
      })
      .where(where);
    return { body, leaseId, replay: item.attempted !== null };
  });
  if (!claim) return;
  const result = yield* sendEmail(key, id, claim.body);
  // A rejected replay says nothing about the earlier, ambiguous attempt.
  const status =
    claim.replay && result.status === "failed" ? "review" : result.status;
  yield* store(async (tx) => {
    const [saved] = await tx
      .update(notices)
      .set({
        ...result,
        status,
        leaseId: null,
        dueAt:
          result.status === "unknown"
            ? sql`clock_timestamp()+interval '5 minutes'`
            : null,
      })
      .where(
        and(
          eq(notices.id, id),
          eq(notices.leaseId, claim.leaseId),
          eq(notices.status, "sending"),
        ),
      )
      .returning({ id: notices.id });
    if (saved) await reconcileReceipts(tx, id);
  });
});

export const recoverNotices = Effect.fn("recoverNotices")(function* () {
  const config = emailScope();
  if (!config) return;
  const key = process.env.RESEND_API_KEY;
  const callback = process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI;
  if (
    !key ||
    digest(key) !== config.keyFingerprint ||
    !callback ||
    !URL.canParse(callback) ||
    !signingSecret()
  )
    return yield* new NoticesUnavailable();
  const url = new URL(callback);
  if (url.protocol !== "https:" && url.hostname !== "localhost")
    return yield* new NoticesUnavailable();
  const link = new URL("/account#notifications", url.origin).href;
  const batch = yield* store((tx) =>
    tx
      .select({ id: notices.id, ownerId: notices.ownerId })
      .from(notices)
      .where(sql`${notices.dueAt} <= clock_timestamp()`)
      .orderBy(notices.dueAt)
      .limit(12),
  );
  yield* Effect.forEach(
    batch,
    (item) => dispatch(item, config.sender, key, link),
    { concurrency: 2, discard: true },
  );
});

const runtime = globalThis as typeof globalThis & {
  noticeWorkerStarted?: boolean;
};

export function startNoticeDelivery() {
  if (!emailScope() || runtime.noticeWorkerStarted) return;
  runtime.noticeWorkerStarted = true;
  const worker = Effect.runFork(
    recoverNotices().pipe(
      Effect.catch(() =>
        Effect.sync(() =>
          console.warn(
            "Email delivery unavailable. Saved notifications will be checked again.",
          ),
        ),
      ),
      Effect.repeat(Schedule.spaced("5 seconds")),
    ),
  );
  const stop = () => Effect.runFork(Fiber.interrupt(worker));
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
