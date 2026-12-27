import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";

const require = createRequire(import.meta.url);

// Exercise Playwright's real filtering and repetition without running a
// console or discovering anything outside this disposable test directory.
test("a release batch requires each distinct journey to pass once", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nmt-release-runner-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = {
    workers: 1,
    reporter: [[require.resolve("../test/release-reporter.ts")]],
    projects: [{ name: "owners", metadata: { required: { access: 2 } } }],
  };
  await writeFile(
    join(dir, "playwright.config.cjs"),
    "module.exports = " + JSON.stringify(config),
  );
  const playwright = JSON.stringify(require.resolve("@playwright/test"));
  await writeFile(
    join(dir, "access.spec.ts"),
    `const { test } = require(${playwright});
     test("owner", async () => {});
     test("visitor", async () => {});`,
  );

  function run(...flags) {
    const result = spawnSync(
      process.execPath,
      [
        require.resolve("@playwright/test/cli"),
        "test",
        "--project=owners",
        ...flags,
      ],
      { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 30_000 },
    );
    if (result.error) throw result.error;
    return { status: result.status, log: result.stdout + result.stderr };
  }

  const complete = run();
  assert.equal(complete.status, 0, complete.log);

  const missing = run("--grep=visitor");
  assert.equal(missing.status, 1, missing.log);
  assert.match(missing.log, /access needs 2 cases, found 1/);

  const repeated = run("--grep=visitor", "--repeat-each=2");
  assert.equal(repeated.status, 1, repeated.log);
  assert.match(repeated.log, /access needs 2 cases, found 1/);

  const duplicate = run("--repeat-each=2");
  assert.equal(duplicate.status, 1, duplicate.log);
  assert.match(duplicate.log, /Unverified in access .* owner/);
});
