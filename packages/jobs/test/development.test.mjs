import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, writeFile, rm, symlink } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

test("duplicate local task IDs identify both exports before the page opens", async (t) => {
  const root = await mkdtemp(resolve("test/local-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tasks"));
  for (const file of ["a.js", "b.ts"]) {
    await writeFile(
      join(root, "tasks", file),
      `
      import {task} from "@nmt/jobs";
      export const report = task({id:"weekly",run(){throw Error("private diagnostic")}});
    `,
    );
  }
  await assert.rejects(
    promisify(execFile)(process.execPath, [resolve("dist/dev.js")], {
      cwd: root,
      env: {},
      windowsHide: true,
      timeout: 10000,
    }),
    (error) => {
      assert.equal(error.code, 1);
      assert.ok(!error.stdout);
      assert.ok(error.stderr.includes("weekly"));
      assert.ok(
        error.stderr.includes("tasks/a.js") &&
          error.stderr.includes("tasks/b.ts"),
      );
      return true;
    },
  );
});

async function development(t, source, env = {}) {
  const root = await mkdtemp(resolve("test/local-"));
  await mkdir(join(root, "tasks"));
  await mkdir(join(root, "node_modules"));
  await symlink(root, join(root, "node_modules", "workspace"), "junction");
  await writeFile(join(root, "tasks/example.cjs"), source);
  await writeFile(join(root, ".env"), "DATABASE_URL=synthetic");
  await writeFile(join(root, ".env.production"), "DATABASE_URL=synthetic");
  const child = spawn(process.execPath, [resolve("dist/dev.js")], {
    cwd: root,
    env,
    windowsHide: true,
    stdio: "pipe",
  });
  const closed = once(child, "close");
  let output = "";
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  t.after(async () => {
    child.stdin.end();
    await closed;
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
    assert.ok(!output.includes("private diagnostic"));
  });
  const lines = createInterface(child.stdout)[Symbol.asyncIterator]();
  const startup = (await lines.next()).value ?? "";
  const origin = startup.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(origin, "The CLI starts in the service root");
  const authorization = "Bearer nmt_local_" + randomBytes(32).toString("hex");
  const post = (path, body, headers = {}) =>
    globalThis.fetch(origin + path, {
      method: "POST",
      headers: {
        origin,
        authorization,
        "Content-Type": "application/json",
        ...headers,
      },
      redirect: "error",
      body: JSON.stringify(body),
    });
  const { pair } = await (await post("/state")).json();
  assert.ok((await lines.next()).value.includes(pair));
  child.stdin.write("\n");
  await lines.next();
  const latest = async () => (await (await post("/state")).json()).latest;
  async function run(payload) {
    const response = await post("/run", { taskId: "example", payload });
    assert.equal(response.status, 202);
    for (let i = 0; i < 100; i++) {
      const current = await latest();
      if (["Succeeded", "Failed"].includes(current.state)) return current;
      await delay(100);
    }
    assert.fail("Local run did not finish");
  }
  return { post, run, latest, root };
}

test("local JS discovery and checkpoint continuation have no production configuration or network", async (t) => {
  let requests = 0;
  const target = createServer((request, response) => {
    requests++;
    response.writeHead(401).end();
  });
  target.listen(0, "127.0.0.1");
  await once(target, "listening");
  t.after(() => target.close());
  const url = "http://127.0.0.1:" + target.address().port;
  const { run, root } = await development(
    t,
    `
    const {task,tasks} = require("@nmt/jobs");
    const fs = require("node:fs");
    const leaked = process.env.NMT_JOBS_TOKEN || process.env.NMT_JOBS_URL || process.env.DATABASE_URL;
    if (leaked || fs.existsSync(".env") || fs.existsSync(".env.production")) throw Error("unexpected settings");
    console.log("private diagnostic");
    module.exports = task({
      id:"example",
      async run({url, files}, {checkpoint,waitFor}) {
        for (const file of files) {
          try { fs.readFileSync(file); return "inherited file"; } catch {}
        }
        try { await tasks.trigger("other", null); return "triggered"; } catch {}
        try { await fetch(url); return "connected"; } catch {}
        if (checkpoint === undefined) return waitFor(1,null);
        return {resumed:checkpoint === null};
      },
    });`,
    {
      NMT_JOBS_URL: url,
      NMT_JOBS_TOKEN: "nmt_jobs_" + randomBytes(32).toString("base64url"),
      DATABASE_URL: url,
    },
  );
  const result = await run({
    url,
    files: [
      join(root, ".env.production"),
      join(root, "node_modules/workspace/.env.production"),
    ],
  });
  assert.equal(result.state, "Succeeded");
  assert.equal(result.result, '{"resumed":true}');
  assert.equal(result.attempts, 2);
  assert.equal(requests, 0);
});

test("the local page never returns Jobs credentials in diagnostics or results", async (t) => {
  const { run } = await development(
    t,
    `
    const {task} = require("@nmt/jobs");
    const {randomBytes} = require("node:crypto");
    module.exports = task({id:"example",run(prefix) {
      console.error("private diagnostic");
      if (!prefix) throw Error("private diagnostic");
      return prefix === "local" ? "nmt_local_" + randomBytes(32).toString("hex")
        : "nmt_jobs_" + randomBytes(32).toString("base64url");
    }});`,
  );
  for (const input of [null, "local", "production"]) {
    const result = await run(input);
    assert.equal(result.state, "Failed");
    assert.ok(!result.result);
    assert.ok(!result.message.includes("private diagnostic"));
  }
});

test("local submission bounds JSON and keeps one active run through a wait", async (t) => {
  const { post, latest, run } = await development(
    t,
    `
    const {task} = require("@nmt/jobs");
    module.exports = task({
      id: "example",
      run(input, {waitFor}) {
        if (input === "oversized") return waitFor(1, "é".repeat(32000));
        if (input === "invalid") return {missing:undefined};
        if (input === "late") return waitFor(604800, {});
        return waitFor(60,{step:2});
      }
    });`,
  );
  const input = { taskId: "example", payload: null };
  for (const extra of [
    { payload: "é".repeat(128000) },
    { payload: "a".repeat(300000) },
    { environmentId: "production" },
    { checkpoint: { step: 2 } },
  ]) {
    const refused = await post("/run", { ...input, ...extra });
    assert.equal(refused.status, 400);
  }
  assert.equal(
    (await post("/run", input, { cookie: "synthetic=1" })).status,
    403,
  );
  assert.equal((await post("/run", input, { authorization: "" })).status, 401);
  assert.equal(await latest(), undefined);
  for (const payload of ["oversized", "invalid", "late"]) {
    const failed = await run(payload);
    assert.equal(failed.state, "Failed");
    assert.equal(failed.checkpoints, 0);
  }
  const attempts = await Promise.all([
    post("/run", input),
    post("/run", input),
  ]);
  assert.deepEqual(attempts.map((reply) => reply.status).sort(), [202, 409]);
  const accepted = await latest();
  for (let i = 0; i < 50 && (await latest()).state === "Running"; i++) {
    await delay(100);
  }
  assert.equal((await latest()).state, "Waiting");
  assert.equal((await post("/run", input)).status, 409);
  assert.equal((await latest()).id, accepted.id);
});
