import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
  symlink,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import test from "node:test";
import { promisify } from "node:util";

async function discover(t, files, prepare) {
  const root = await mkdtemp(resolve("test/guest-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
  const inventory = Object.keys(files);
  await prepare?.(root, inventory);
  await writeFile(join(root, "source.json"), JSON.stringify(inventory));
  await promisify(execFile)(
    process.execPath,
    [resolve("dist/discover.js"), "source.json", "report.json"],
    { cwd: root, env: {}, timeout: 10000, windowsHide: true },
  );
  return JSON.parse(await readFile(join(root, "report.json"), "utf8"));
}

test("a build cannot turn an inventoried module into a link to a different service", async (t) => {
  const result = await discover(
    t,
    {
      "other/task.js": "process.exit(1)",
    },
    async (root, inventory) => {
      await symlink(join(root, "other"), join(root, "tasks"), "junction");
      inventory.push("tasks/task.js");
    },
  );
  assert.deepEqual(result, { error: "import", module: "tasks/task.js" });
});

test("CommonJS tasks work with ordinary imports and generated files stay excluded", async (t) => {
  const result = await discover(t, {
    "tasks/sync.cjs": `const {task} = require("@nmt/jobs");
      module.exports = {
        sync: task({id:"sync",run(){},resources:{scratchBytes:256000000}}),
        helper: () => {}
      };`,
    "tasks/client.generated.ts": "process.exit(1)",
  });
  assert.deepEqual(result, {
    tasks: [
      {
        module: "tasks/sync.cjs",
        exportName: "sync",
        id: "sync",
        resources: { scratchBytes: 256000000 },
        serialization: "json",
      },
    ],
  });
});

test("CommonJS discovers assigned export objects once, without evaluating helpers", async (t) => {
  const report = await discover(t, {
    "tasks/reports.cjs": `const {task} = require("@nmt/jobs");
      const tasks = {
        daily: task({id:"daily",run(){ process.exit(1) }}),
        weekly: task({id:"weekly",run(){ process.exit(1) }}),
        get helper() { throw new Error("Not a task") },
        other: {id:"other",run(){}}
      };
      module.exports = tasks;`,
    "tasks/sync.cjs": `const {task} = require("@nmt/jobs");
      module.exports = task({id:"sync",run(){ process.exit(1) }});`,
    "tasks/ordinary.mjs": `import {task} from "@nmt/jobs";
      export default { nested: task({id:"nested",run(){}}) };`,
  });
  assert.deepEqual(
    report.tasks.map(({ id, exportName }) => [id, exportName]),
    [
      ["daily", "daily"],
      ["weekly", "weekly"],
      ["sync", "default"],
    ],
  );
});

test("only an explicitly safe task can declare bounded additional attempts", async (t) => {
  const discoverRetry = (retry) =>
    discover(t, {
      "tasks/sync.ts": `import {task} from "@nmt/jobs";
        export const sync = task({id:"sync",run(){},retry:${JSON.stringify(retry)}});`,
    });
  const policy = { safe: true, maxAdditionalAttempts: 2 };
  const report = await discoverRetry(policy);
  assert.deepEqual(report.tasks?.[0]?.retry, policy);

  for (const retry of [
    { maxAdditionalAttempts: 1 },
    { safe: false, maxAdditionalAttempts: 1 },
    { safe: true },
    { ...policy, maxAdditionalAttempts: -1 },
    { ...policy, maxAdditionalAttempts: 1.5 },
    { ...policy, maxAdditionalAttempts: 11 },
    { ...policy, delay: 0 },
  ]) {
    assert.deepEqual(await discoverRetry(retry), {
      error: "retry",
      module: "tasks/sync.ts",
    });
  }
});

test("discovery reports each hook's own retry policy without invoking it", async (t) => {
  const report = await discover(t, {
    "tasks/sync.ts": `import {task} from "@nmt/jobs";
      export const sync = task({
        id: "sync",
        run() {},
        onFailure: {
          run() { process.exit(1) },
          retry: {safe: true, maxAdditionalAttempts: 2}
        },
        onCancel: {run() { process.exit(1) }}
      });`,
  });
  assert.deepEqual(report.tasks?.[0]?.onFailure, {
    retry: { safe: true, maxAdditionalAttempts: 2 },
  });
  assert.deepEqual(report.tasks[0].onCancel, {});
});

test("invalid export names produce a module-specific registration error", async (t) => {
  const report = await discover(t, {
    "tasks/mailer.mjs": `import {task} from "@nmt/jobs";
      const mail = task({id:"send-mail",run(){}});
      export {mail as "send-mail"};`,
  });
  assert.deepEqual(report, { error: "exportName", module: "tasks/mailer.mjs" });
});

test("the guest reports actionable definition errors without module diagnostics", async (t) => {
  for (const [code, definition] of [
    ["id", '{id: "bad id", run(){}}'],
    ["handler", '{id: "send", run: 3}'],
    ["hook", '{id:"send", run(){}, onCancel:{}}'],
    [
      "hook",
      '{id:"send", run(){}, onFailure:{run(){}, retry:{maxAdditionalAttempts:1}}}',
    ],
    [
      "hook",
      '{id:"send", run(){}, onCancel:{run(){}, retry:{safe:true,maxAdditionalAttempts:3}}}',
    ],
    ["resources", '{id: "send", run(){}, resources: {scratchBytes:-1}}'],
    ["serialization", '{id: "send", run(){}, serialization: "yaml"}'],
    ["options", '{id: "send", run(){}, retries: 5}'],
    ["import", "(() => {throw new Error('private details')})()"],
  ]) {
    const report = await discover(t, {
      "tasks/send.mjs": `import {task} from "@nmt/jobs"; export const send = task(${definition});`,
    });
    assert.deepEqual(report, { error: code, module: "tasks/send.mjs" });
  }
});

test("ordinary JS and TS task exports are discovered without running handlers", async (t) => {
  const fail = "throw new Error('Not a task module')";
  const report = await discover(t, {
    "tasks/greet.ts": `import { task } from "@nmt/jobs";
      import { title } from "../helper.js";
      export const options = {id: "unused", run() {}};
      const local = task(options);
      export const greet = task({ id: title, run: async ({ name }: { name: string }) => {
        process.exit(1);
      }});`,
    "helper.js": 'export const title = "greet";',
    "tasks/daily/send.js": `import { task } from "@nmt/jobs";
      export default task({ id: "send", run() { process.exit(1) }});`,
    "tasks/helpers.js": "export const plain = {id: 'other', run() {}};",
    "tasks/dist/generated.js": fail,
    "tasks/sub/build/file.ts": fail,
    "tasks/.git/file.ts": fail,
    "tasks/node_modules/dependency/index.js": fail,
    "tasks/generated/file.ts": fail,
    "tasks/api.d.ts": fail,
    "other/tasks/fail.js": fail,
  });
  assert.deepEqual(report, {
    tasks: [
      {
        id: "send",
        module: "tasks/daily/send.js",
        exportName: "default",
        serialization: "json",
      },
      {
        id: "greet",
        module: "tasks/greet.ts",
        exportName: "greet",
        serialization: "json",
      },
    ],
  });
});
