import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { json } from "node:stream/consumers";
import test from "node:test";
import { ownerTasks } from "@nmt/jobs/owner";

async function consoleStub(t, handle) {
  const session = randomUUID();
  const server = createServer((request, response) => {
    if (
      request.headers.origin !== origin ||
      request.headers.cookie !== "__Host-nmt-session=" + session ||
      request.headers.authorization ||
      request.headers.accept !== "application/json"
    ) {
      response.writeHead(401).end();
      return;
    }
    handle(request, response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "http://localhost:" + server.address().port;
  return { origin, session };
}

function paused() {
  return {
    id: randomUUID(),
    taskId: "report",
    releaseId: randomUUID(),
    commit: "a".repeat(40),
    version: 1,
    state: "queued",
    status: "queued",
    retryHold: "compatibility",
    heldByVersion: 2,
    externalChange: false,
    apiChange: null,
    deadline: "2027-01-03T12:00:00.000Z",
    canCancel: true,
    expired: false,
    expiresAt: null,
    hookState: null,
    hookHold: null,
  };
}

test("owner status reads one pinned run with a session and rejects a different run's reply", async (t) => {
  const run = paused();
  let reply = run;
  const connection = await consoleStub(t, (req, res) => {
    if (req.method !== "GET" || req.url !== "/api/jobs/runs/" + run.id) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({ ...reply, result: "private", payload: "private" }),
    );
  });
  const client = ownerTasks(connection);
  assert.deepEqual(await client.status(run.id), run);
  reply = paused();
  await assert.rejects(client.status(run.id), /confirm/i);
});

test("cancellation checks the receipt and reads the winner after a lost reply", async (t) => {
  const run = {
    ...paused(),
    status: "succeeded",
    state: "terminal",
    expired: true,
    canCancel: false,
    retryHold: null,
    expiresAt: "2027-01-04 12:00 UTC",
  };
  let reply;
  const connection = await consoleStub(t, async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "GET" && req.url === "/api/jobs/runs/" + run.id) {
      res.end(JSON.stringify(run));
      return;
    }
    if (
      req.method !== "DELETE" ||
      req.url !== "/api/jobs/runs" ||
      req.headers["content-type"] !== "application/json"
    ) {
      res.writeHead(400).end();
      return;
    }
    assert.deepEqual(await json(req), { runId: run.id });
    if (reply) res.end(JSON.stringify(reply));
    else req.socket.destroy();
  });
  const client = ownerTasks(connection);
  await assert.rejects(client.cancel(run.id), /confirm/i);
  reply = { id: randomUUID() };
  await assert.rejects(client.cancel(run.id), /confirm/i);
  reply = { id: run.id };
  assert.deepEqual(await client.cancel(run.id), run);
});

test("owner submission retries exactly the same console request and distinguishes conflicts and quota", async (t) => {
  const run = paused();
  const submission = {
    projectId: 42,
    environmentId: randomUUID(),
    serviceId: randomUUID(),
    taskId: run.taskId,
    idempotencyKey: randomUUID(),
    payload: { name: "synthetic" },
  };
  const receipt = { id: run.id, state: "queued", version: 1, expired: false };
  const requests = [];
  let status = 0;
  let reply = receipt;
  const connection = await consoleStub(t, async (req, res) => {
    if (
      req.method !== "POST" ||
      req.url !== "/api/jobs/runs" ||
      req.headers["content-type"] !== "application/json"
    ) {
      res.writeHead(400).end();
      return;
    }
    requests.push(await json(req));
    if (!status) req.socket.destroy();
    else
      res
        .writeHead(status, { "content-type": "application/json" })
        .end(JSON.stringify(reply));
  });
  const client = ownerTasks(connection);
  await assert.rejects(client.submit(submission), /same key/i);
  status = 202;
  assert.deepEqual(await client.submit(submission), receipt);
  assert.deepEqual(requests, [submission, submission]);
  status = 409;
  reply = {
    message: "This key was used for a different request. Choose a new key.",
  };
  await assert.rejects(client.submit(submission), {
    status,
    message: reply.message,
  });
  status = 429;
  reply = { resetsAt: "2027-01-01T00:00:00.000Z", account: "/account" };
  await assert.rejects(client.submit(submission), {
    status,
    ...reply,
    message: /Usage quota exhausted.*00:00 UTC/,
  });
  await assert.rejects(
    client.submit({ ...submission, payload: { x: undefined } }),
    /JSON/,
  );
  await assert.rejects(
    client.submit({ ...submission, ownerId: "another" }),
    /JSON/,
  );
  assert.equal(requests.length, 4);
});

test("owner commands do not follow redirects or mix backend and session credentials", async (t) => {
  const id = randomUUID();
  let requests = 0;
  let forwarded = false;
  const connection = await consoleStub(t, (req, res) => {
    requests++;
    if (req.url === "/forward") {
      forwarded = true;
      res.end();
      return;
    }
    res.writeHead(307, { location: "/forward" }).end();
  });
  for (const invalid of [
    { origin: connection.origin + "/" },
    { origin: connection.origin + "?query" },
    { session: connection.session + "; another=cookie" },
    { token: randomUUID() },
  ]) {
    const client = ownerTasks({ ...connection, ...invalid });
    await assert.rejects(client.status(id), /origin and session/);
    await assert.rejects(client.cancel(id), /origin and session/);
  }
  assert.equal(requests, 0);
  const owner = ownerTasks(connection);
  await assert.rejects(owner.cancel("../trigger"), /run ID/);
  await assert.rejects(owner.status(id), /confirm/i);
  await assert.rejects(owner.cancel(id), /confirm/i);
  assert.equal(requests, 2);
  assert.equal(forwarded, false);
});

test("an interrupted owner cancellation sends no command or status request", async (t) => {
  let requests = 0;
  const connection = await consoleStub(t, (req, res) => {
    requests++;
    res.writeHead(500).end();
  });
  const client = ownerTasks(connection);
  await assert.rejects(
    client.cancel(randomUUID(), { signal: globalThis.AbortSignal.abort() }),
    /confirm/i,
  );
  assert.equal(requests, 0);
});
