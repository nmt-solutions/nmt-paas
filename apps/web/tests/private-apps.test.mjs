import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import activation from "@/config/activation.json";
import config from "@/config/private-host.json";

test("only the paired host and verified operator can change private apps", async (t) => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(
    "create schema nmt_web_preview_7c7376b; set search_path=nmt_web_preview_7c7376b",
  );
  await pg.exec(
    await readFile(
      new URL("../../../scripts/private-preview/schema.sql", import.meta.url),
      "utf8",
    ),
  );
  t.mock.module("@repo/database", {
    namedExports: { database: drizzle({ client: pg }) },
  });
  const user = {
    id: "operator",
    email: "owner@example.com",
    emailVerified: true,
  };
  let session = null;
  t.mock.module("../src/services/console-session.ts", {
    namedExports: { consoleSession: async () => session },
  });
  const { GET, POST } = await import("../src/app/api/private-apps/route.ts");
  const host = generateKeyPairSync("ed25519");
  const operator = generateKeyPairSync("ed25519");
  const publicKey = ({ publicKey }) =>
    publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const origin = "https://deploy.example.com";
  const url = origin + "/api/private-apps";
  const get = () => GET(new Request(url));
  const send = (body, role, keys) => {
    const bytes = JSON.stringify(body);
    const headers = { origin, "content-type": "application/json" };
    if (role)
      headers["x-nmt-" + role] = sign(
        null,
        Buffer.from(url + "\n" + bytes),
        keys.privateKey,
      ).toString("base64url");
    return POST(new Request(url, { method: "POST", headers, body: bytes }));
  };
  assert.equal((await get()).status, 403);
  activation.workos = true;
  Object.assign(config, {
    mode: "operator",
    origin,
    hostKey: publicKey(host),
    operatorKey: publicKey(operator),
    operatorEmailHash: createHash("sha256").update(user.email).digest("hex"),
  });
  const app = {
    name: "clock",
    port: 18100,
    source: "a".repeat(64),
    result: null,
    stamp: Date.now(),
  };
  assert.equal((await send(app)).status, 403);
  assert.equal((await send(app, "host", operator)).status, 403);
  assert.equal((await send({ ...app, stamp: 0 }, "host", host)).status, 403);
  assert.equal((await send(app, "host", host)).status, 204);
  assert.equal((await send(app, "host", host)).status, 409);
  session = { user: { ...user, emailVerified: false } };
  assert.equal((await get()).status, 403);
  session = { user: { ...user, email: "other@example.com" } };
  assert.equal((await get()).status, 403);
  session = { user };
  const [row] = await (await get()).json();
  const change = {
    name: app.name,
    source: app.source,
    version: row.version,
    action: "deploy",
    stamp: Date.now(),
  };
  assert.equal((await send({ ...change, script: "unapproved" })).status, 400);
  assert.equal((await send({ ...change, source: "b".repeat(64) })).status, 409);
  const result = await send(change);
  assert.equal(result.status, 202);
  const { id, requestId } = await result.json();
  assert.equal((await send(change, "operator", operator)).status, 409);
  const { pending } = await import("../src/services/preview-releases.ts");
  assert.equal((await pending())[0].id, id);
  const report = (phase, stamp, job = { id, requestId }) =>
    send(
      { ...app, result: { ...job, phase }, stamp: app.stamp + stamp },
      "host",
      host,
    );
  assert.equal((await report("queued", 1)).status, 204);
  assert.equal((await pending()).length, 0);
  assert.equal((await report("building", 2)).status, 204);
  assert.equal((await report("live", 3)).status, 204);
  const latest = async () => (await (await get()).json())[0];
  const live = await latest();
  assert.equal(live.activeId, id);
  assert.equal(live.verdict, null);
  const review = {
    ...change,
    version: live.version,
    action: "review",
    deploymentId: id,
    verdict: "passed",
  };
  assert.equal((await send(review, "operator", operator)).status, 403);
  assert.equal((await send(review)).status, 204);
  assert.equal((await latest()).verdict, "passed");
  assert.equal((await send({ ...review, verdict: "failed" })).status, 409);
  const redeploy = await send({ ...change, version: (await latest()).version });
  assert.equal(redeploy.status, 202);
  const job = await redeploy.json();
  assert.equal((await report("live", 4, job)).status, 204);
  const second = await latest();
  assert.equal(second.verdict, null);
  assert.equal(second.history[1].verdict, "passed");
  assert.equal(
    (await send({ ...review, version: second.version })).status,
    409,
  );
  assert.equal(
    (
      await send({
        ...review,
        version: second.version,
        deploymentId: job.id,
        verdict: "failed",
      })
    ).status,
    204,
  );
  assert.equal((await latest()).verdict, "failed");
  assert.equal((await report("live", 5)).status, 409);
  activation.publicWorkloads = true;
  assert.equal((await get()).status, 403);
  assert.equal((await send(app, "host", host)).status, 403);
});
