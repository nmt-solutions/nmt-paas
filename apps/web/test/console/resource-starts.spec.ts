import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.use({ integrations: "capacity" });
test.setTimeout(120_000);

test("competing starts share capacity, survive reload and never imply a running service", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  host.identity.id = "user_capacity";
  const scope = {
    nodeId: randomUUID(),
    hostId: "1".repeat(64),
    ownerId: "user_operator",
    action: "enroll",
    challenge: randomUUID(),
  };
  // Three physical cores leave room for one 750m sandbox in the Free pool.
  host.workload.evidence.cpuMillicores = 3000;
  await db.query(
    `INSERT INTO "WorkloadNodes"
      (id, "hostId", "ownerId", name, "publicKey", "bundleDigest", revision, action,
       challenge, "startedAt", "finishedAt", "enrolledAt", receipt)
     VALUES ($1, $2, $3, 'Private', $4, repeat('3',64), 1, 'enroll', $5,
       now(), now(), now(), $6)`,
    [
      scope.nodeId,
      scope.hostId,
      scope.ownerId,
      host.workload.publicKey,
      scope.challenge,
      JSON.stringify(host.workload.sign(scope)),
    ],
  );
  await db.exec(`
    INSERT INTO "Projects" (id, name, "userId", "createdBy")
    VALUES (501, 'Shop', 'user_capacity', 'user_capacity'),
           (502, 'Support', 'user_capacity', 'user_capacity');
    INSERT INTO "ProjectServices" ("projectId", name, kind, "createdBy")
    VALUES (501, 'Store', 'frontend', 'user_capacity'),
           (502, 'Help', 'frontend', 'user_capacity');
  `);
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
