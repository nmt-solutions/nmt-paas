import { expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { test } from "./fixture";
import { localJobs } from "./local-jobs";

test.use({ trace: "off", video: "off", screenshot: "off" });

test("the author runs a local task and sees the same run resume after reload", async ({
  page,
}) => {
  const cleanup = new AsyncDisposableStack();
  try {
    const { helper } = await localJobs(page, cleanup);
    await page.getByLabel("JSON input").fill('{"name":1e999}');
    await page.getByRole("button", { name: "Run locally" }).click();
    await expect(page.getByRole("alert")).toContainText("Enter valid JSON.");
    await page.getByLabel("JSON input").fill('{"name":"Asha"}');
    await page.getByRole("button", { name: "Run locally" }).click();
    const run = page.getByRole("region", { name: "Latest local run" });
    await expect(run).toContainText("Waiting");
    await expect(run).toContainText("Resumes at");
    const identity = await run.locator("code").innerText();
    expect(identity).toMatch(/^local_[a-f0-9-]{36}$/);
    await writeFile(helper, 'export const greeting = "Changed";');
    await page.reload();
    await expect(run).toContainText(identity);
    await expect(run).toContainText("Succeeded", { timeout: 12000 });
    await expect(run).not.toContainText("Resumes at");
    await expect(run).toContainText("2 attempts");
    await expect(run).toContainText("1 checkpoint");
    expect(JSON.parse(await run.locator("pre").innerText())).toEqual({
      text: "Hello Asha",
      page: 2,
    });
    await page.reload();
    await expect(run).toContainText(identity);
    await expect(run).toContainText("Hello Asha");
    expect(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth),
    ).toBe(true);
  } finally {
    await cleanup.disposeAsync();
  }
});
