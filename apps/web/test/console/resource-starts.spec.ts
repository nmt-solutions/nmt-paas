import { openConsole, test } from "./fixture";
import { expect } from "@playwright/test";
import { seed } from "./capacity-fixture";

test.use({ integrations: "capacity" });
test.setTimeout(120_000);

test("competing starts share capacity, survive reload and never imply a running service", async ({
  page,
  browser,
  consoleApp: { db, host, origin },
}) => {
  await seed(db, host);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const project = page.getByRole("region", { name: "Shop" });
  const dialog = page.getByRole("dialog");
  const hardware = project.getByRole("button", { name: "Hardware for Store" });
  await hardware.click();
  await dialog.getByRole("button", { name: "Save hardware" }).click();
  await hardware.click();
  const request = dialog.getByRole("button", { name: "Request start" });
  await request.click();
  await expect(dialog.getByRole("status")).toContainText("Hardware reserved");
  await page.reload();
  await expect(project.getByText("Not running")).toBeVisible();
  await hardware.click();
  await expect(dialog.getByRole("status")).toContainText("Hardware reserved");
  await expect(
    dialog.getByRole("button", { name: "Release reservation" }),
  ).toBeVisible();
  const close = dialog.getByRole("button", { name: "Close dialog" });
  await close.click();
  const other = page.getByRole("button", { name: "Hardware for Help" });
  await other.click();
  await dialog.getByRole("button", { name: "Save hardware" }).click();
  await other.click();
  await request.click();
  const state = dialog.getByRole("status");
  await expect(state).toContainText("Waiting for capacity");
  await expect(dialog.getByText(/Wait ends/)).toBeVisible();
  const deadline = await dialog.locator("time").getAttribute("datetime");
  expect(Date.parse(deadline!) - Date.now()).toBeGreaterThan(890_000);
  expect(Date.parse(deadline!) - Date.now()).toBeLessThanOrEqual(900_000);
  await page.reload();
  await expect(page.getByText("Not running", { exact: true })).toHaveCount(2);
  await other.click();
  await expect(dialog.locator("time")).toHaveAttribute("datetime", deadline!);
  await close.click();
  const account = await page.context().newPage();
  await account.goto(origin + "/account");
  const capacity = account.getByRole("region", { name: "Shared limits" });
  await expect(capacity).toContainText("0.5 of 4 CU active");
  await expect(capacity).toContainText("512 MB of 2 GB persistent data");
  const waiting = account.getByRole("region", { name: "Waiting for capacity" });
  await expect(waiting).toContainText("Support · Help");
  await expect(waiting.locator("time")).toHaveAttribute("datetime", deadline!);
  await expect(account.getByText("0 of 200 CU-hours used")).toBeVisible();
  const otherOwner = await browser.newPage();
  try {
    host.identity.id = "user_capacity_neighbor";
    await openConsole(otherOwner, origin);
    await otherOwner.goto(origin + "/account?ownerId=user_capacity");
    const limits = otherOwner.getByRole("region", { name: "Shared limits" });
    await expect(limits).toContainText("0 of 4 CU active");
    await expect(limits).toContainText("0 MB of 2 GB persistent data");
    await expect(otherOwner.locator("body")).not.toContainText(
      "Support · Help",
    );
    const response = await otherOwner.request.get(
      origin + "/api/trpc/account.plan",
    );
    expect((await response.json()).result.data.json.capacity.waiting).toEqual(
      [],
    );
  } finally {
    host.identity.id = "user_capacity";
    await otherOwner.close();
  }
  await hardware.click();
  const secondTab = await page.context().newPage();
  try {
    await secondTab.goto(origin + "/projects");
    await secondTab.getByRole("button", { name: "Hardware for Store" }).click();
    const otherDialog = secondTab.getByRole("dialog");
    await expect(otherDialog.getByRole("status")).toContainText(
      "Hardware reserved",
    );
    await otherDialog
      .getByRole("button", { name: "Release reservation" })
      .click();
    await expect(otherDialog.getByRole("status")).toContainText(
      "Reservation released",
    );
    await expect(state).toContainText("Reservation released", {
      timeout: 10_000,
    });
    await expect(
      dialog.getByRole("button", { name: "Release reservation" }),
    ).toHaveCount(0);
  } finally {
    await secondTab.close();
  }
  await close.click();
  await other.click();
  await expect(state).toContainText("Hardware reserved", { timeout: 15_000 });
  await expect(state).toContainText("Not running");
  await account.reload();
  await expect(capacity).toContainText("0.5 of 4 CU active");
  await expect(waiting).toHaveCount(0);
  await account.close();

  await close.click();
  await page.setViewportSize({ width: 375, height: 812 });
  await hardware.click();
  await request.click();
  await expect(state).toContainText("Waiting for capacity");
  await expect(
    dialog.getByRole("button", { name: "Cancel request" }),
  ).toBeInViewport();
  // Advance only the disposable request's clock. Releasing its competitor
  // must never promote an expired start, even on the next server sweep.
  await db.exec(`UPDATE "ResourceStarts" SET deadline = now() - interval '1 second'
    WHERE "ownerId" = 'user_capacity' AND state = 'waiting'`);
  await expect(state).toContainText("Wait expired", { timeout: 10_000 });
  await close.click();
  await other.click();
  await dialog.getByRole("button", { name: "Release reservation" }).click();
  await expect(state).toContainText("Reservation released");
  await page.reload();
  await hardware.click();
  await expect(state).toContainText("Wait expired");
  await expect(state).toContainText("Not running");
  await request.click();
  await expect(state).toContainText("Hardware reserved");
  await dialog.getByRole("button", { name: "Release reservation" }).click();
  await expect(state).toContainText("Reservation released");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await db.exec(`
    UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"='user_capacity'
  `);
  await request.click();
  await expect(state).toContainText("Compute allowance exhausted");
  await page.reload();
  await hardware.click();
  await expect(state).toContainText("Compute allowance exhausted");
  await expect(state).toContainText("Not running");
  await expect(
    dialog.getByRole("link", { name: "View allowance" }),
  ).toHaveAttribute("href", "/account");
});
