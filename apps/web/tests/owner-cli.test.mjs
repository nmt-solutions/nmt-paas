import assert from "node:assert/strict";
import { command } from "./owner-command.mjs";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { json } from "node:stream/consumers";
import test from "node:test";

async function consoleStub(t, handle) {
  const session = randomUUID();
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (
      req.headers.cookie !== "__Host-nmt-session=" + session ||
      req.headers.origin !== origin ||
      req.headers.authorization
    ) {
      res.writeHead(401).end();
      return;
    }
    handle(req, res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "http://localhost:" + server.address().port;
  return { origin, session };
}

test("task CLI keeps input on stdin, prints only the receipt and hides arbitrary server errors", async (t) => {
  const submission = {
    projectId: 19,
    environmentId: randomUUID(),
    serviceId: randomUUID(),
    taskId: "sync",
    payload: { note: randomUUID() },
    idempotencyKey: randomUUID(),
  };
  const receipt = {
    id: randomUUID(),
    version: 3,
    state: "queued",
    expired: false,
  };
  let accepted = true;
  const connection = await consoleStub(t, async (req, res) => {
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/api/jobs/runs");
    const input = await json(req);
    assert.equal(input.idempotencyKey, submission.idempotencyKey);
    assert.equal(input.payload.note === submission.payload.note, true);
    const message = connection.session + input.payload.note;
    if (accepted)
      res.writeHead(202).end(JSON.stringify({ ...receipt, output: message }));
    else res.writeHead(503).end(JSON.stringify({ message }));
  });
  const invoke = () =>
    command("tasks", ["submit"], { ...connection, submission });
  const first = await invoke();
  assert.equal(first.code, 0);
  assert.equal(first.stderr.length, 0);
  assert.equal(first.stdout.includes(connection.session), false);
  assert.deepEqual(JSON.parse(first.stdout), receipt);
  accepted = false;
  const retry = await invoke();
  assert.equal(retry.code, 1);
  assert.equal(retry.stdout.length, 0);
  assert.equal(retry.stderr.includes(connection.session), false);
  assert.equal(retry.stderr.includes(submission.payload.note), false);
  assert.match(retry.stderr, /same key/i);
});

test("task CLI refuses a submission envelope on cancel without contacting the console", async (t) => {
  let requests = 0;
  const connection = await consoleStub(t, (_request, response) => {
    requests++;
    response.writeHead(400).end();
  });
  const submission = {
    projectId: 19,
    serviceId: randomUUID(),
    environmentId: randomUUID(),
    taskId: "sync",
    idempotencyKey: randomUUID(),
    payload: { note: randomUUID() },
  };

  // A launcher can accidentally reuse stdin from the previous invocation.
  const result = await command("tasks", ["cancel", randomUUID()], {
    ...connection,
    submission,
  });
  assert.equal(result.code, 1);
  assert.equal(requests, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /standard input/i);
  for (const value of [
    connection.session,
    submission.idempotencyKey,
    submission.payload.note,
  ]) {
    assert.equal(result.stderr.includes(value), false);
  }
});

test("task CLI distinguishes an unconfirmed stop from cancellation and refuses redirects", async (t) => {
  const run = {
    id: randomUUID(),
    taskId: "sync",
    releaseId: randomUUID(),
    version: 2,
    commit: "c".repeat(40),
    state: "running",
    status: "cancelling",
    retryHold: null,
    hookState: null,
    hookHold: null,
    heldByVersion: null,
    externalChange: false,
    apiChange: null,
    deadline: "2027-01-03T12:00:00.000Z",
    canCancel: false,
    expired: false,
    expiresAt: null,
  };
  let redirect = false;
  let forwarded = false;
  const connection = await consoleStub(t, async (req, res) => {
    if (req.url === "/forward") {
      forwarded = true;
      res.end();
      return;
    }
    if (req.method === "DELETE") {
      assert.equal(req.url, "/api/jobs/runs");
      assert.deepEqual(await json(req), { runId: run.id });
      res.end(JSON.stringify({ id: run.id }));
      return;
    }
    assert.equal(req.url, "/api/jobs/runs/" + run.id);
    if (redirect) res.writeHead(307, { location: "/forward" }).end();
    else res.end(JSON.stringify(run));
  });
  const cancel = await command("tasks", ["cancel", run.id], connection);
  assert.equal(cancel.code, 0);
  assert.deepEqual(JSON.parse(cancel.stdout), run);
  run.state = "terminal";
  run.status = "cancelled";
  const status = () => command("tasks", ["status", run.id], connection);
  assert.deepEqual(JSON.parse((await status()).stdout), run);
  redirect = true;
  assert.equal((await status()).code, 1);
  assert.equal(forwarded, false);
});

test("apply binds acknowledgment to the exact review and recovers a committed request after the source advances", async (t) => {
  const target = {
    projectId: 7,
    serviceId: randomUUID(),
    requestId: randomUUID(),
  };
  const commit = "b".repeat(40);
  const selection = "1".repeat(64);
  const review = "2".repeat(64);
  const warning = "The last published commit was aaaaaaaa.";
  const decision = { review, decision: "acknowledge", buildOnly: false };
  const operation = {
    ...decision,
    requestId: target.requestId,
    commit,
    selection,
    state: "released",
    outcome: "published",
    reason: null,
    warnings: [warning],
  };
  let saved = false;
  let mismatched = false;
  let latest = target.requestId;
  const connection = await consoleStub(t, async (req, res) => {
    const url = new URL(req.url, connection.origin);
    function reply(value) {
      res.end(JSON.stringify({ result: { data: { json: value } } }));
    }
    if (req.method === "GET") {
      assert.equal(url.pathname, "/api/trpc/project.releaseStatus");
      assert.deepEqual(JSON.parse(url.searchParams.get("input")), {
        json: target,
      });
      reply({
        enabled: true,
        commit: saved ? "c".repeat(40) : commit,
        selection: saved ? "3".repeat(64) : selection,
        requested: saved ? operation : null,
        provenance: saved ? { releaseId: latest } : null,
        status: "Running",
        proposal: {
          ...decision,
          review: saved ? "4".repeat(64) : review,
          warnings: [warning],
          job: false,
          held: 0,
          output: connection.session,
        },
      });
      return;
    }
    assert.equal(url.pathname, "/api/trpc/project.requestRelease");
    assert.equal(req.method, "POST");
    assert.deepEqual(await json(req), {
      json: { ...target, selection, ...decision },
    });
    if (!saved) {
      saved = true;
      req.socket.destroy();
      return;
    }
    reply({
      ...operation,
      requestId: mismatched ? randomUUID() : target.requestId,
      output: connection.session,
    });
  });
  const apply = (...flags) =>
    command(
      "apply",
      ["7", target.serviceId, target.requestId, commit, ...flags],
      connection,
    );
  const prompt = await apply();
  assert.equal(prompt.code, 2);
  assert.equal(prompt.stdout.includes(connection.session), false);
  assert.equal(JSON.parse(prompt.stdout).retryWith, "--acknowledge " + review);
  assert.deepEqual(JSON.parse(prompt.stdout).warnings, [warning]);
  assert.equal((await apply("--force", review)).code, 1);
  assert.equal((await apply("--acknowledge", "5".repeat(64))).code, 1);
  assert.equal(saved, false);
  const retry = () => apply("--acknowledge", review);
  const lost = await retry();
  assert.equal(lost.code, 1);
  assert.match(lost.stderr, /same request ID/);
  const recovered = await retry();
  assert.equal(recovered.code, 0);
  assert.equal(recovered.stdout.includes(connection.session), false);
  assert.deepEqual(JSON.parse(recovered.stdout), {
    ...operation,
    status: "Running",
  });
  latest = randomUUID();
  assert.deepEqual(JSON.parse((await retry()).stdout), operation);
  mismatched = true;
  assert.equal((await retry()).code, 1);
});

test("force never overrides unavailable hardware and hides unexpected server details", async (t) => {
  const commit = "a".repeat(40);
  const review = "1".repeat(64);
  const connection = await consoleStub(t, async (req, res) => {
    if (req.method === "GET") {
      const status = {
        enabled: true,
        status: "Not running",
        provenance: null,
        commit,
        requested: null,
        selection: "b".repeat(64),
        proposal: {
          decision: "force",
          review,
          buildOnly: false,
          job: false,
          held: 1,
          warnings: [
            "Older jobs may be incompatible with this API. Held jobs stay paused.",
          ],
        },
      };
      res.end(JSON.stringify({ result: { data: { json: status } } }));
      return;
    }
    const input = (await json(req)).json;
    assert.equal(input.review, review);
    assert.equal(input.decision, "force");
    const failure = {
      code: -32600,
      message:
        "This size is unavailable. Reopen Hardware to check your choices.",
      data: { code: "BAD_REQUEST", httpStatus: 400, stack: connection.session },
    };
    res.writeHead(400).end(JSON.stringify({ error: { json: failure } }));
  });
  const result = await command(
    "apply",
    ["7", randomUUID(), randomUUID(), commit, "--force", review],
    connection,
  );
  assert.equal(result.code, 1);
  assert.equal(result.stderr.includes(connection.session), false);
  assert.match(result.stderr, /This size is unavailable/);
});
