import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import process from "node:process";
import test from "node:test";
import { promisify } from "node:util";

async function guest(t, input = {}) {
  const root = await mkdtemp(resolve("test/guest-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tasks"));
  await writeFile(
    join(root, "tasks/greet.ts"),
    `
    import { task } from "@nmt/jobs";
    export const greet = task({
      id: "welcome",
      run: async ({ name }) => ({ message: "Hello, " + name + "!" }),
      onFailure: {
        async run({ name }, {runId}) {
          if (name !== "Asha" || runId !== "8c6f1704-6cad-44c2-a7c2-74d307c4c2cc")
            throw Error("wrong run");
        }
      },
      onCancel: {run() {throw Error("private")}},
    });
    export const other = task({id: "other", run(){throw Error("private")}});
    export const noisy = task({
      id: "noisy",
      run({ extra }) {
        process.stdout.write("é".repeat(50000));
        if (extra) console.error("Private input");
        return 42;
      }
    });
    export const batch = task({
      id: "batch",
      run({ name }, { checkpoint, waitFor }) {
        if (checkpoint === undefined) return waitFor(60, { page: 2 });
        return { name, page: checkpoint.page };
      }
    });
    export const pause = task({
      id: "pause",
      run({ seconds, progress }, { waitFor }) {
        return waitFor(seconds, progress);
      }
    });
  `,
  );
  const token = randomBytes(32).toString("hex");
  await writeFile(
    join(root, "input"),
    JSON.stringify({
      token,
      module: "tasks/greet.ts",
      exportName: "greet",
      id: "welcome",
      payload: { name: "Asha" },
      maxResultBytes: 1000000,
      ...input,
    }),
  );
  await promisify(execFile)(
    process.execPath,
    [resolve("dist/execute.js"), "input", "output"],
    { cwd: root, env: {}, timeout: 10000, windowsHide: true },
  );
  const [credential, result] = (
    await readFile(join(root, "output"), "utf8")
  ).split("\n");
  assert.ok(credential === token);
  return result;
}

test("the guest calls only the selected task export with the accepted JSON", async (t) => {
  assert.equal(await guest(t), '{"message":"Hello, Asha!"}');
});

test("the guest bounds both streams together and returns only a safe byte summary with the result", async (t) => {
  const job = {
    id: "noisy",
    exportName: "noisy",
    logRate: 100000,
    logBytes: 10000000,
  };
  assert.equal(await guest(t, job), "log:100000:0:42");
  assert.equal(
    await guest(t, { ...job, payload: { extra: true } }),
    "log:100000:1:42",
  );
});

test("the guest invokes only the assigned hook and returns no customer output", async (t) => {
  const runId = "8c6f1704-6cad-44c2-a7c2-74d307c4c2cc";
  assert.equal(await guest(t, { hook: "onFailure", runId }), "null");
  assert.equal(await guest(t, { hook: "onCancel", runId }), "");
  assert.equal(
    await guest(t, {
      id: "batch",
      exportName: "batch",
      hook: "onCancel",
      runId,
    }),
    "",
  );
});

test("a durable wait restarts the selected export with saved progress and the original input", async (t) => {
  const job = { id: "batch", exportName: "batch", maxCheckpointBytes: 64000 };
  assert.equal(await guest(t, job), 'wait:60:{"page":2}');
  assert.equal(
    await guest(t, { ...job, checkpoint: { page: 2 } }),
    '{"name":"Asha","page":2}',
  );
});

test("wrong identities, rejected values and handler errors return a bounded failure without details", async (t) => {
  for (const input of [
    { id: "other" },
    { maxResultBytes: 5 },
    { id: "other", exportName: "other" },
  ]) {
    assert.equal(await guest(t, input), "");
  }
});

test("the guest refuses invalid durations, missing progress and oversized UTF-8 checkpoints", async (t) => {
  const job = { id: "pause", exportName: "pause", maxCheckpointBytes: 4 };
  const pause = (payload) => guest(t, { ...job, payload });
  assert.equal(await pause({ seconds: 1, progress: "é" }), 'wait:1:"é"');
  for (const payload of [
    { seconds: 0, progress: null },
    { seconds: 1.2, progress: null },
    { seconds: "2", progress: null },
    { seconds: 2 },
    { seconds: 2, progress: "éé" },
  ]) {
    assert.equal(await pause(payload), "");
  }
});
