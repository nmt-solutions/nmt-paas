import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { json } from "node:stream/consumers";
import { once } from "node:events";
import { env } from "node:process";
import test from "node:test";
import * as jobs from "@nmt/jobs";

test("tasks.trigger exposes the monthly reset only for an allowance rejection", async (t) => {
  const resetsAt = "2027-01-01T00:00:00.000Z";
  const refusal = { resetsAt, account: "/account" };
  let response = refusal;
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(429, { "content-type": "application/json" });
    res.end(JSON.stringify(response));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  env.NMT_JOBS_URL = "http://127.0.0.1:" + server.address().port;
  env.NMT_JOBS_TOKEN = "nmt_jobs_" + randomBytes(32).toString("base64url");
  t.after(() => {
    delete env.NMT_JOBS_URL;
    delete env.NMT_JOBS_TOKEN;
    server.close();
  });
  const idempotencyKey = "retry-after-reset";
  const submit = () => jobs.tasks.trigger("greet", null, { idempotencyKey });
  await assert.rejects(submit(), {
    status: 429,
    idempotencyKey,
    message: /Usage quota exhausted.*2027-01-01.*upgrade/i,
    ...refusal,
  });
  response = { message: "Queue full" };
  await assert.rejects(submit(), {
    status: 429,
    idempotencyKey,
    message: "Task submission rejected.",
  });
  response = { message: "Your task queue is full. Try again later." };
  await assert.rejects(submit(), {
    status: 429,
    idempotencyKey,
    message: "Your task queue is full. Try again later.",
  });
});

test("tasks.trigger refuses a development credential or non-origin URL before sending anything", async (t) => {
  let requests = 0;
  const server = createServer((request, response) => {
    requests++;
    response.writeHead(401).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  env.NMT_JOBS_URL = "http://127.0.0.1:" + server.address().port;
  env.NMT_JOBS_TOKEN = "nmt_local_" + randomBytes(32).toString("hex");
  t.after(() => {
    delete env.NMT_JOBS_URL;
    delete env.NMT_JOBS_TOKEN;
    server.close();
  });
  await assert.rejects(jobs.tasks.trigger("greet", null), jobs.TriggerError);
  env.NMT_JOBS_TOKEN = "nmt_jobs_" + randomBytes(32).toString("base64url");
  env.NMT_JOBS_URL += "/other?redirect";
  await assert.rejects(jobs.tasks.trigger("greet", null), jobs.TriggerError);
  assert.equal(requests, 0);
});

test("tasks.trigger authenticates outside the payload and preserves a key after an uncertain reply", async (t) => {
  const token = "nmt_jobs_" + randomBytes(32).toString("base64url");
  const accepted = {
    id: randomUUID(),
    version: 2,
    state: "queued",
    expired: false,
  };
  const requests = [];
  const server = createServer(async (req, res) => {
    if (
      req.url !== "/api/jobs/trigger" ||
      req.method !== "POST" ||
      req.headers.authorization !== "Bearer " + token
    ) {
      res.writeHead(401).end();
      return;
    }
    requests.push(await json(req));
    if (requests.length === 1) {
      req.socket.destroy();
      return;
    }
    res
      .writeHead(202, { "content-type": "application/json" })
      .end(JSON.stringify(accepted));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  env.NMT_JOBS_URL = "http://127.0.0.1:" + server.address().port;
  env.NMT_JOBS_TOKEN = token;
  t.after(() => {
    delete env.NMT_JOBS_URL;
    delete env.NMT_JOBS_TOKEN;
    server.close();
  });

  let key;
  await assert.rejects(
    jobs.tasks.trigger("greet", { name: "Asha" }),
    (error) => {
      key = error.idempotencyKey;
      return (
        typeof key === "string" &&
        key.length > 0 &&
        !error.message.includes(token)
      );
    },
  );
  const run = await jobs.tasks.trigger(
    "greet",
    { name: "Asha" },
    { idempotencyKey: key },
  );
  assert.equal(run.id, accepted.id);
  const input = {
    taskId: "greet",
    payload: { name: "Asha" },
    idempotencyKey: key,
  };
  assert.deepEqual(requests, [input, input]);
});

test(
  "interrupting a partial trigger receipt closes the request and retains the retry key",
  { timeout: 2500 },
  async (t) => {
    const controller = new globalThis.AbortController();
    const closed = Promise.withResolvers();
    const server = createServer((request, response) => {
      request.resume();
      response.once("close", closed.resolve);
      response.writeHead(202).write("{");
      controller.abort();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    env.NMT_JOBS_URL = "http://127.0.0.1:" + server.address().port;
    env.NMT_JOBS_TOKEN = "nmt_jobs_" + randomBytes(32).toString("base64url");
    t.after(() => {
      delete env.NMT_JOBS_URL;
      delete env.NMT_JOBS_TOKEN;
      server.closeAllConnections();
      server.close();
    });

    const pending = jobs.tasks.trigger("greet", null, {
      signal: controller.signal,
      idempotencyKey: "lost-confirmation",
    });
    await assert.rejects(pending, {
      idempotencyKey: "lost-confirmation",
      message: /same idempotency key/,
    });
    await closed.promise;
  },
);
