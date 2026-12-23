import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { json } from "node:stream/consumers";
import { Effect } from "effect";
import {
  fixtureChallenge,
  signingKey,
} from "../../../tests/node-credentials.mjs";

test("stop receipts must confirm the same action, operation and runtime, without redirects", async (t) => {
  const command = {
    operationId: crypto.randomUUID(),
    targetId: crypto.randomUUID(),
    ownerId: "test-owner",
    hostId: "test-host",
    appId: 3,
    deploymentId: 31,
    runtimeId: "a".repeat(64),
    action: "stop" as const,
  };
  let reply: object | null = null;
  const server = createServer(async (req, res) => {
    if (fixtureChallenge(req, res)) return;
    assert.equal(req.url, "/api/v1/node/operations");
    assert.ok(req.headers.authorization?.startsWith("NMT "));
    assert.deepEqual(await json(req), command);
    if (reply === null) {
      res.writeHead(307, { location: "/other" }).end();
      return;
    }
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify(reply));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  Object.assign(process.env, {
    NODE_SIGNING_KEY: signingKey,
    API_BASE_URL: `http://127.0.0.1:${address.port}/api/v1`,
  });
  const { operateRuntime } = await import("../src/node-operation");
  const stop = () => Effect.runPromise(operateRuntime(command));
  assert.equal(await stop(), "unknown");
  for (const mismatch of [
    { action: "inspect" },
    { state: "running" },
    { operationId: crypto.randomUUID() },
    { runtimeId: "b".repeat(64) },
    { hostId: "foreign" },
    { ownerId: "other" },
    { diagnostic: "private" },
  ]) {
    reply = { ...command, state: "stopped", ...mismatch };
    assert.equal(await stop(), "unknown");
  }
  reply = { ...command, state: "stopped" };
  assert.equal(await stop(), "stopped");
});
