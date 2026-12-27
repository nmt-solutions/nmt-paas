import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, beforeEach, test } from "node:test";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";
import session from "../src/config/session.json";
import { noticeMailbox } from "../test/console/notice-mail";
import { db, published, stageJobRelease } from "./task-submission-fixture";

const mail = await noticeMailbox();
after(() => {
  mail.close();
});
Object.assign(session.workosConnection, {
  apiHostname: "127.0.0.1",
  port: mail.port,
  https: false,
});
Object.assign(process.env, mail.env, {
  WORKOS_API_KEY: "sk_fixture",
  WORKOS_CLIENT_ID: "client_fixture",
  NEXT_PUBLIC_WORKOS_REDIRECT_URI:
    "https://console.example.invalid/api/auth/callback",
});
const { ownerNotices } = await import("../src/services/owner-notices");
const { recoverNotices } = await import("../src/services/notice-delivery");
const settings = (await import("../src/config/email.json")).default;
const closed = { ...settings };
beforeEach(() => {
  Object.assign(settings, closed);
  mail.identity.verified = true;
  mail.identity.wrongOwner = false;
});
const run = (signal?: AbortSignal) =>
  Effect.runPromise(
    recoverNotices().pipe(
      Effect.provideService(FetchHttpClient.Fetch, mail.fetch),
    ),
    { signal },
  );

test("only verified sending scope can dispatch an owner publication, once across competing workers", async () => {
  const index = mail.messages.length;
  const job = await published();
  const next = await stageJobRelease(job);
  await Promise.all([next.publish(), next.publish()]);
  const history = () => Effect.runPromise(ownerNotices(job.ownerId));
  assert.equal((await history()).items.length, 1);
  await run();
  for (const invalid of [
    { enabled: false },
    { permission: "full_access" },
    { keyDomain: "other.invalid" },
    { keyFingerprint: "0".repeat(64) },
    { signedWebhooks: false },
    { p17Passed: false },
  ]) {
    Object.assign(settings, mail.settings, invalid);
    if (invalid.keyFingerprint)
      await assert.rejects(run(), { _tag: "NoticesUnavailable" });
    else await run();
  }
  assert.equal(mail.messages.length, index);
  Object.assign(settings, mail.settings);
  await Promise.all([run(), run()]);
  await run();
  assert.equal(mail.messages.length, index + 1);
  const page = await history();
  assert.equal(page.emailEnabled, true);
  const [notice] = page.items;
  assert.equal(notice?.status, "accepted");
  const sent = mail.messages[index]!;
  assert.ok(sent.valid);
  assert.equal(sent.notice, notice?.id);
  assert.equal(sent.key, "notice/" + notice?.id);
  assert.ok(
    sent.text.includes("https://console.example.invalid/account#notifications"),
  );
  assert.ok(!sent.text.includes(job.ownerId));
  await db.query('update "Projects" set "userId"=$1 where id=$2', [
    "another",
    job.target.projectId,
  ]);
  assert.deepEqual((await history()).items, []);
  assert.deepEqual(
    (await Effect.runPromise(ownerNotices("another"))).items,
    [],
  );
});

test("one compatibility review identifies the affected release without including the run payload", async () => {
  Object.assign(settings, mail.settings);
  const job = await published();
  const { submitTask } = await import("../src/services/task-submission");
  await Effect.runPromise(submitTask(job.ownerId, job.input));
  const next = await stageJobRelease(job);
  await next.publish();
  const index = mail.messages.length;
  await run();
  const [item] = (await Effect.runPromise(ownerNotices(job.ownerId))).items;
  assert.equal(mail.messages.length, index + 1);
  const message = mail.messages[index]!;
  assert.ok(message.text.includes(job.releaseId));
  assert.ok(!message.text.includes(job.input.payload.name));
  assert.ok(!JSON.stringify(item).includes(job.input.payload.name));
  assert.ok(!JSON.stringify(item).includes(mail.identity.email));
});

async function deliver(event: ReturnType<typeof mail.event>) {
  const { POST } = await import("../src/app/api/email/webhook/route");
  const response = await POST(
    new Request("https://console.example.invalid/api/email/webhook", event),
  );
  assert.equal(await response.text(), "");
  return response.status;
}

test("only a signed matching callback updates delivery and a bounce survives replays and late delivery", async () => {
  Object.assign(settings, mail.settings);
  const job = await published();
  await (await stageJobRelease(job)).publish();
  await run();
  const index = mail.messages.length - 1;
  const status = async () =>
    (await Effect.runPromise(ownerNotices(job.ownerId))).items[0]?.status;
  assert.equal(
    await deliver(mail.event(index, "bounced", { altered: true })),
    401,
  );
  assert.equal(
    await deliver(mail.event(index, "delivered", { timestamp: 1 })),
    401,
  );
  for (const mismatch of [
    { providerId: randomUUID() },
    { notice: randomUUID() },
    { from: "other@example.invalid" },
    { to: "other@example.invalid" },
  ]) {
    await deliver(mail.event(index, "bounced", mismatch));
  }
  assert.equal(await status(), "accepted");
  const receipt = mail.event(index, "delivered");
  // In-flight delivery reports must still settle if outgoing mail is paused.
  settings.enabled = false;
  assert.equal(await deliver(receipt), 200);
  assert.equal(await status(), "delivered");
  const bounce = mail.event(index, "bounced");
  assert.deepEqual(
    await Promise.all([deliver(bounce), deliver(bounce)]),
    [200, 200],
  );
  assert.equal(await deliver(receipt), 200);
  await deliver(mail.event(index, "delivered"));
  await deliver(mail.event(index, "sent"));
  assert.equal(await status(), "bounced");
  assert.equal(
    await deliver(mail.event(index, "sent", { id: bounce.headers["svix-id"] })),
    409,
  );
});

test("a rejected retry cannot rule out delivery of the original request", async () => {
  Object.assign(settings, mail.settings);
  const rejected = await published();
  const uncertain = await published();
  const status = async (owner: string) =>
    (await Effect.runPromise(ownerNotices(owner))).items[0]?.status;

  try {
    await (await stageJobRelease(rejected)).publish();
    mail.transport.reject = true;
    await run();
    assert.equal(await status(rejected.ownerId), "failed");

    await (await stageJobRelease(uncertain)).publish();
    mail.transport.reject = false;
    mail.transport.loseResponse = true;
    const index = mail.messages.length;
    await run();
    assert.equal(await status(uncertain.ownerId), "unknown");

    mail.transport.loseResponse = false;
    mail.transport.reject = true;
    await db.query(
      'update "OwnerNotices" set "dueAt"=now() where "ownerId"=$1',
      [uncertain.ownerId],
    );
    await run();
    assert.equal(await status(uncertain.ownerId), "review");
    assert.equal(await deliver(mail.event(index, "delivered")), 200);
    assert.equal(await status(uncertain.ownerId), "delivered");
  } finally {
    mail.transport.reject = false;
    mail.transport.loseResponse = false;
  }
});

test("an ambiguous send cannot be replayed under a different sending credential", async () => {
  Object.assign(settings, mail.settings);
  const job = await published();
  await (await stageJobRelease(job)).publish();
  const index = mail.messages.length;
  try {
    mail.transport.loseResponse = true;
    await run();
    mail.transport.loseResponse = false;
    const replacement = randomUUID();
    process.env.RESEND_API_KEY = replacement;
    Object.assign(settings, {
      keyFingerprint: createHash("sha256").update(replacement).digest("hex"),
    });
    await db.query(
      'update "OwnerNotices" set "dueAt"=now() where "ownerId"=$1',
      [job.ownerId],
    );
    await run();
  } finally {
    mail.transport.loseResponse = false;
    Object.assign(process.env, mail.env);
    Object.assign(settings, mail.settings);
  }
  assert.equal(mail.messages.length, index + 1);
  const history = await Effect.runPromise(ownerNotices(job.ownerId));
  assert.equal(history.items[0]?.status, "review");
});

test("a lost response beyond 24 hours needs matching signed evidence, never another send", async () => {
  Object.assign(settings, mail.settings);
  const job = await published();
  await (await stageJobRelease(job)).publish();
  const index = mail.messages.length;
  mail.transport.loseResponse = true;
  try {
    await run();
  } finally {
    mail.transport.loseResponse = false;
  }
  const read = async () =>
    (await Effect.runPromise(ownerNotices(job.ownerId))).items;
  const [notice] = await read();
  assert.equal(notice?.status, "unknown");
  await db.query(
    `update "OwnerNotices" set "dueAt"=now(),"firstAttemptAt"=now()-interval '25 hours'
   where id=$1`,
    [notice.id],
  );
  await Promise.all([run(), run()]);
  assert.equal(mail.messages.length, index + 1);
  assert.equal((await read())[0]?.status, "review");
  const other = await published();
  await (await stageJobRelease(other)).publish();
  await run();
  assert.equal(
    await deliver(mail.event(index + 1, "bounced", { notice: notice.id })),
    204,
  );
  assert.equal((await read())[0]?.status, "review");
  assert.equal(await deliver(mail.event(index, "delivered")), 200);
  await run();
  const latest = await read();
  assert.equal(latest.length, 1);
  assert.equal(latest[0]?.id, notice.id);
  assert.equal(latest[0]?.status, "delivered");
  assert.equal(mail.messages.length, index + 2);
});

test("an unverified or different identity and a retired service never receive an email", async () => {
  Object.assign(settings, mail.settings);
  const start = mail.messages.length;
  for (const state of ["unverified", "wrong", "retired"]) {
    const job = await published();
    await (await stageJobRelease(job)).publish();
    mail.identity.verified = state !== "unverified";
    mail.identity.wrongOwner = state === "wrong";
    if (state === "retired") {
      await db.query(
        `update "ProjectServices" set retirement='{"pending":[]}' where id=$1`,
        [job.target.serviceId],
      );
    }
    await run();
    const { items } = await Effect.runPromise(ownerNotices(job.ownerId));
    if (state === "retired") assert.deepEqual(items, []);
    else assert.equal(items[0]?.status, "failed");
  }
  assert.equal(mail.messages.length, start);
});

test("a broken signing connection blocks dispatch until it is repaired", async () => {
  Object.assign(settings, mail.settings);
  const job = await published();
  await (await stageJobRelease(job)).publish();
  const before = mail.messages.length;
  process.env.RESEND_WEBHOOK_SECRET = "invalid";
  try {
    await assert.rejects(run(), { _tag: "NoticesUnavailable" });
  } finally {
    Object.assign(process.env, mail.env);
  }
  assert.equal(mail.messages.length, before);
  await run();
  assert.equal(mail.messages.length, before + 1);
});

test("a receipt during a lost claim is drained after restart before any retry", async () => {
  Object.assign(settings, mail.settings);
  const job = await published();
  await (await stageJobRelease(job)).publish();
  const index = mail.messages.length;
  const stop = new AbortController();
  mail.transport.onReceive = () => stop.abort();
  try {
    await assert.rejects(run(stop.signal));
  } finally {
    mail.transport.onReceive = undefined;
  }
  const history = async () =>
    (await Effect.runPromise(ownerNotices(job.ownerId))).items;
  const [notice] = await history();
  assert.equal(notice?.status, "sending");
  assert.equal(await deliver(mail.event(index, "delivered")), 200);
  await db.query(`update "OwnerNotices" set "dueAt"=now() where id=$1`, [
    notice.id,
  ]);
  await Promise.all([run(), run()]);
  assert.equal(mail.messages.length, index + 1);
  assert.equal((await history())[0]?.status, "delivered");
});

test("a short outage reuses the original request but a changed mailbox cannot receive a replay", async () => {
  Object.assign(settings, mail.settings);
  const job = await published();
  const other = await published();
  const start = mail.messages.length;
  await (await stageJobRelease(job)).publish();
  mail.transport.loseResponse = true;
  try {
    await run();
  } finally {
    mail.transport.loseResponse = false;
  }
  const expire = (owner: string) =>
    db.query(`update "OwnerNotices" set "dueAt"=now() where "ownerId"=$1`, [
      owner,
    ]);
  await expire(job.ownerId);
  await run();
  assert.equal(mail.messages.length, start + 2);
  assert.equal(mail.messages[start]?.key, mail.messages[start + 1]?.key);
  assert.equal(
    (await Effect.runPromise(ownerNotices(job.ownerId))).items.length,
    1,
  );
  await (await stageJobRelease(other)).publish();
  const email = mail.identity.email;
  try {
    mail.transport.loseResponse = true;
    await run();
    await expire(other.ownerId);
    mail.identity.email = "changed@example.invalid";
    await run();
  } finally {
    mail.identity.email = email;
    mail.transport.loseResponse = false;
  }
  assert.equal(mail.messages.length, start + 3);
  assert.equal(
    (await Effect.runPromise(ownerNotices(other.ownerId))).items[0]?.status,
    "review",
  );
});
