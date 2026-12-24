import { expect, type Page } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

export async function localJobs(page: Page, cleanup: AsyncDisposableStack) {
  const root = await mkdtemp(resolve("../../.console-e2e-local-"));
  cleanup.defer(() =>
    rm(root, { recursive: true, force: true, maxRetries: 4 }),
  );

  await mkdir(join(root, "tasks/reports"), { recursive: true });
  await mkdir(join(root, "node_modules/words"), { recursive: true });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      type: "module",
      dependencies: { "@nmt/jobs": "0.1.0", words: "1.0.0" },
    }),
  );
  await writeFile(
    join(root, "node_modules/words/package.json"),
    '{"name":"words","type":"module","main":"index.js"}',
  );
  await writeFile(
    join(root, "node_modules/words/index.js"),
    'export const prefix = "Hello";',
  );
  const helper = join(root, "greeting.js");
  await writeFile(helper, 'export { prefix as greeting } from "words";');
  await writeFile(
    join(root, "tasks/reports/hello.ts"),
    `import { task } from "@nmt/jobs";
      import { greeting } from "../../greeting.js";
      let called = false;
      export const hello = task({
        id: "hello",
        run({ name }: { name: string }, { checkpoint, waitFor }) {
          if (called) throw Error("Expected a fresh handler");
          called = true;
          if (checkpoint === undefined) {
            return waitFor(3, { page: 2 });
          }
          return { text: greeting + " " + name, page: checkpoint.page };
        }
      });`,
  );
  const cli = spawn(
    process.execPath,
    [resolve("../../packages/jobs/dist/dev.js")],
    {
      cwd: root,
      env: { NODE_ENV: "test" },
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  const exited = once(cli, "exit");
  cleanup.defer(async () => {
    cli.stdin.end();
    await exited;
  });
  const lines = createInterface(cli.stdout)[Symbol.asyncIterator]();
  const startup = (await lines.next()).value ?? "";
  const origin = startup.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  if (!origin) throw Error("Local Jobs did not start");
  await page.setViewportSize({ width: 375, height: 812 });
  const pairing = page.waitForRequest(origin + "/state");
  await page.goto(origin);
  await expect(
    page.getByText("Local development", { exact: true }),
  ).toBeVisible();
  const code = await page.getByLabel("Pairing code").innerText();
  expect(code).toMatch(/^[a-f0-9]{8}$/);
  expect((await lines.next()).value).toContain(code);
  cli.stdin.write("\n");

  await page.getByLabel("Task", { exact: true }).selectOption("hello");

  const authorization = await (await pairing).headerValue("authorization");
  if (!authorization) throw Error("Missing development credential");
  return { origin, authorization, helper };
}
