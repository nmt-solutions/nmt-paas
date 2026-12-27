import { expect } from "@playwright/test";
import { openConsole, ownerConnection, test, verifyAdmin } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "controlRecovery",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(300_000);

test("a restored console holds the old node and resumes one pinned run after independent clearance", async ({
  page,
  consoleApp,
}) => {
  const { host, origin, management, tasks, payments } = consoleApp;
  if (!management || !tasks || !payments)
    throw new Error("Expected isolated recovery services");
  await seed(management, host, 8000);
  await management.exec(`INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (501,'Reports','job','user_capacity'),(501,'Ledger','database','user_capacity');
    INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed')`);
  host.releases.files = {
    "tasks/greet.ts":
      'import {task} from "@nmt/jobs"; export const greet=task({id:"greet",run:async()=>42})',
  };
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const runs = dialog.getByRole("list", { name: "Recent runs" });
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  await button("Hardware for Ledger").click();
  await button("Save hardware").click();
  await button("Source for Reports").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await button("Release Reports").click();
  await button("Publish job image").click();
  await expect(dialog.getByText(/^Current version 1/)).toBeVisible({
    timeout: 35000,
  });
  await management.snapshot();
  await button("Run greet").click();
  await dialog.getByLabel("JSON input").fill("{}");
  await button("Submit run").click();
  await expect(runs).toContainText("Queued");
  const id = await runs.locator("code").innerText();
  await expect.poll(async () => !!(await tasks.getJob(id))).toBe(true);
  const old = (await tasks.getJob(id))!.data;

  await page.route("https://checkout.razorpay.com/**", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: "window.Razorpay=class {constructor(options){this.options=options} open(){this.options.modal.ondismiss()}}",
    }),
  );
  await page.goto(origin + "/account");
  await page.getByText("Billing", { exact: true }).click();
  await page.getByLabel("Quote for").selectOption({ label: "100 CU-hours" });
  await button("Review quote").click();
  await button("Checkout").click();
  await expect.poll(() => payments.orders.length).toBe(1);
  const before = await ownerConnection(page, origin);
  await page.goto("about:blank");
  const restored = await management.restore(() =>
    payments.capture(payments.orders[0]!),
  );
  // Use the same browser cookie against the restarted console. An empty
  // cookie jar would also produce a 401 without testing revocation.
  await page.goto(restored);
  await expect(
    page.getByRole("link", { name: "Log in" }).first(),
  ).toBeVisible();
  const after = await ownerConnection(page, restored);
  expect(after.session === before.session).toBe(true);
  expect(
    (await page.request.get(restored + "/api/trpc/account.plan")).status(),
  ).toBe(401);
  await expect
    .poll(
      async () => {
        const refreshed = await tasks.getJob(id);
        return !!refreshed && refreshed.data !== old;
      },
      { timeout: 20000 },
    )
    .toBe(true);
  await tasks.resume();
  await expect.poll(async () => !!(await tasks.getJob(id))).toBe(false);
  expect(host.releases.assigned.size).toBe(0);

  host.identity.id = "user_operator";
  host.permissions.add("admin");
  await page.setViewportSize({ width: 375, height: 812 });
  await openConsole(page, restored);
  await page.goto(restored + "/admin");
  const node = page.getByRole("group", { name: "Private" });
  await expect(node).toContainText("Quarantined");
  await expect(node.getByRole("button", { name: "Resume" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Management database restored")).toBeVisible();
  const inventory = await page.request.get(restored + "/api/trpc/admin.nodes");
  const [held] = (await inventory.json()).result.data.json;
  await node.getByText("Node details").click();
  await expect(node.getByText(held.id)).toBeVisible();
  await expect(node.getByText(`Revision ${held.revision}`)).toBeVisible();
  const resume = () =>
    page.request.post(restored + "/api/trpc/admin.manageNode", {
      headers: { Origin: restored },
      data: {
        json: { id: held.id, revision: held.revision, action: "resume" },
      },
    });
  expect((await resume()).status()).toBe(428);
  await verifyAdmin(page, restored);
  expect((await resume()).status()).toBe(412);
  await page.reload();
  await expect(node).toContainText("Quarantined");
  expect(host.releases.assigned.size).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await management.clearIdleNode();
  await page.reload();
  await node.getByRole("button", { name: "Resume" }).click();
  await node.getByRole("button", { name: "Check again" }).click();
  await expect(node).toContainText("Preflight passed");
  host.identity.id = "user_capacity";
  host.permissions.clear();
  await page.context().clearCookies();
  await openConsole(page, restored);
  await page.goto(restored + "/projects");
  await button("Hardware for Ledger").click();
  await expect(dialog.getByText(/Saved size/)).toContainText("1 GB data");
  await page.keyboard.press("Escape");
  await button("Release Reports").click();
  await expect(runs).toContainText(id);
  await expect(runs).toContainText("Succeeded", { timeout: 60000 });
  expect(host.releases.assigned.size).toBe(1);
  const restarted = await consoleApp.restart();
  await page.goto(restarted + "/account");
  await page.getByText("Billing", { exact: true }).click();
  await expect(
    page.getByText("Payment confirmed", { exact: true }),
  ).toBeVisible();
  expect(payments.orders.length).toBe(1);
  await page.goto(restarted + "/projects");
  await button("Release Reports").click();
  await expect(runs).toContainText("Succeeded");
  expect(host.releases.assigned.size).toBe(1);
});
