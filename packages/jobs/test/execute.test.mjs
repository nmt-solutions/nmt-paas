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
    });
    export const other = task({id: "other", run(){throw Error("private")}});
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

test("wrong identities, rejected values and handler errors return a bounded failure without details", async (t) => {
  for (const input of [
    { id: "other" },
    { maxResultBytes: 5 },
    { id: "other", exportName: "other" },
  ]) {
    assert.equal(await guest(t, input), "");
  }
});
