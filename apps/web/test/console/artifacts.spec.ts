import { expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { openConsole, test } from "./fixture";

test.use({
  integrations: "artifacts",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(150000);

test("an owner uploads the full 8 MiB and downloads the same bytes after reload", async ({
  page,
  consoleApp: { origin, artifacts, db },
}) => {
  await db.exec(
    `INSERT INTO "ProjectServices" ("projectId",kind,name,"createdBy") VALUES (1,'backend','Reports','user_owner')`,
  );
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const open = page.getByRole("button", { name: "Artifacts for Reports" });
  await open.click({ timeout: 15000 });
  const dialog = page.getByRole("dialog");
  // Distinct parts catch truncation or reordering at the multipart boundary.
  const data = Buffer.alloc(8 * 1024 * 1024, 65);
  data.fill(66, 5 * 1024 * 1024);
  await dialog.getByLabel("Choose file").setInputFiles({
    name: "report.txt",
    mimeType: "text/plain",
    buffer: data,
  });
  await dialog.getByRole("button", { name: "Upload", exact: true }).click();
  await expect(dialog.getByText("Ready", { exact: true })).toBeVisible({
    timeout: 15000,
  });
  expect(artifacts!.objects.size).toBe(1);
  expect(artifacts!.uploads.size).toBe(0);
  await page.reload();
  await page.setViewportSize({ width: 375, height: 812 });
  await open.click();
  const download = dialog.getByRole("button", { name: "Download report.txt" });
  await expect(download).toBeInViewport({ ratio: 1 });
  const waiting = page.waitForEvent("download");
  await download.click();
  const saved = await waiting;
  expect(saved.suggestedFilename()).toBe("report.txt");
  expect((await readFile(await saved.path())).equals(data)).toBe(true);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
});

test("a lost verification leaves a recoverable upload, never a second copy", async ({
  page,
  consoleApp: { origin, artifacts, db },
}) => {
  await db.exec(
    `INSERT INTO "ProjectServices" ("projectId",kind,name,"createdBy") VALUES (1,'job','Invoices','user_owner')`,
  );
  const bucket = artifacts!;
  const initial = bucket.objects.size;
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const open = page.getByRole("button", { name: "Artifacts for Invoices" });
  await open.click();
  const dialog = page.getByRole("dialog");
  const input = dialog.getByLabel("Choose file");
  const upload = dialog.getByRole("button", { name: "Upload", exact: true });
  await input.setInputFiles({
    name: "export.bin",
    mimeType: "application/octet-stream",
    buffer: Buffer.alloc(5500000, 8),
  });
  bucket.failure.read = true;
  bucket.failure.loseReply = true;
  await upload.click();
  await expect(dialog.getByRole("alert")).toContainText("Storage unavailable");
  await page.reload();
  await open.click();
  await expect(dialog.getByText("Check needed")).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Download/ })).toHaveCount(0);
  bucket.failure.read = false;
  bucket.failure.loseReply = false;
  await dialog
    .getByRole("button", { name: "Check export.bin" })
    .click({ timeout: 5000 });
  await expect(dialog.getByText("Ready")).toBeVisible();
  expect(bucket.objects.size).toBe(initial + 1);
  expect(bucket.uploads.size).toBe(0);
});

test("the console denies oversize, expired and foreign transfers and retries a storage refusal", async ({
  browser,
  page,
  consoleApp: { origin, host, db, artifacts },
}) => {
  const id = crypto.randomUUID();
  await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId",kind,name,"createdBy") VALUES ($1,1,'job','Receipts','user_owner')`,
    [id],
  );
  const bucket = artifacts!;
  const initial = bucket.objects.size;
  const url = origin + "/api/projects/1/services/" + id + "/artifacts";
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "Artifacts for Receipts" }).click();
  const choose = async (bytes: number) =>
    dialog.getByLabel("Choose file").setInputFiles({
      name: "receipt.txt",
      mimeType: "text/plain",
      buffer: Buffer.alloc(bytes, 65),
    });
  const upload = dialog.getByRole("button", { name: "Upload", exact: true });
  const alert = dialog.getByRole("alert");
  await choose(8388609);
  await upload.click();
  await expect(alert).toContainText("8 MiB");
  const oversized = await page.request.post(url, {
    headers: { Origin: origin },
    data: {
      action: "upload",
      name: "large",
      bytes: 8388609,
      sha256: "a".repeat(64),
      requestId: crypto.randomUUID(),
    },
  });
  expect(oversized.status()).toBe(413);
  expect(bucket.objects.size).toBe(initial);
  await choose(20);
  bucket.failure.put = true;
  await upload.click();
  await expect(alert).toHaveText(
    "Storage unavailable. Check the file status and try again.",
  );
  await expect(dialog.getByText("Upload failed")).toBeVisible();
  expect(bucket.objects.size).toBe(initial);
  bucket.failure.put = false;
  await upload.click();
  await expect(dialog.getByText("Ready", { exact: true })).toBeVisible();
  const download = dialog.getByRole("button", { name: "Download receipt.txt" });
  const foreign = await browser.newPage();
  try {
    host.identity.id = "user_other";
    await openConsole(foreign, origin);
    await foreign.goto(origin + "/projects");
    await expect(
      foreign.getByRole("heading", { name: "Private project" }),
    ).toBeVisible();
    await expect(foreign.getByText("Receipts")).toHaveCount(0);
    let mode = "foreign";
    await page.route(url, async (route) => {
      const request = route.request();
      if (request.method() !== "GET") return route.continue();
      if (mode === "expired") {
        await db.exec(
          `UPDATE "ArtifactGrants" SET "expiresAt"=now()-interval '1 second' WHERE action='read'`,
        );
        return route.continue();
      }
      // Keep the exact grant and present a different authenticated session.
      const authorization = await request.headerValue("authorization");
      if (!authorization) return route.abort();
      const response = await foreign.request.get(url, {
        headers: { authorization },
      });
      return route.fulfill({ response });
    });
    await download.click();
    await expect(alert).toContainText("Access unavailable");
    mode = "expired";
    await download.click();
    await expect(alert).toContainText("Access expired");
  } finally {
    host.identity.id = "user_owner";
    await foreign.close();
  }
  expect(bucket.objects.size).toBe(initial + 1);
});

test("retry after losing the gateway response preserves one verified file", async ({
  page,
  consoleApp: { origin, db, artifacts },
}) => {
  const serviceId = crypto.randomUUID();
  await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId",kind,name,"createdBy") VALUES ($1,1,'job','Exports','user_owner')`,
    [serviceId],
  );
  const initial = artifacts!.objects.size;
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  await page.getByRole("button", { name: "Artifacts for Exports" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Choose file").setInputFiles({
    name: "orders.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("order,quantity"),
  });
  let drop = true;
  await page.route("**/services/" + serviceId + "/artifacts", async (route) => {
    if (route.request().method() !== "PUT" || !drop) return route.continue();
    drop = false;
    const response = await route.fetch();
    expect(response.status()).toBe(204);
    return route.abort();
  });
  const upload = dialog.getByRole("button", { name: "Upload", exact: true });
  await upload.click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await upload.click();
  await expect(upload).toBeEnabled();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "Artifacts for Exports" }).click();
  await expect(
    dialog.getByRole("button", { name: "Download orders.csv" }),
  ).toHaveCount(1);
  expect(artifacts!.objects.size).toBe(initial + 1);
});
