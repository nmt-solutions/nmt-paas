import { expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { openConsole, test } from "./fixture";
import { hostedFixture } from "./hosted-fixture";

// Approved seams for Story 21:
// Chromium checks proof deadlines, renewal and traffic over isolated HTTPS.
// Project API and PostgreSQL cover identity, lifecycle, and competing owners.
// Ingress and URL adapters cover peer trust, pinning, and unsafe destinations.
// No fixture establishes live DNS, certificates, or workload isolation.
test.setTimeout(120_000);

test.use({ integrations: "domains" });

test("a production backend can correct a failed TXT check and revoke the binding", async ({
  channel,
  consoleApp: { db, host, origin, records, databaseURL, activation },
}) => {
  host.identity.id = "owner_shop";
  const serviceId = randomUUID();
  const environmentId = randomUUID();
  await using cleanup = new AsyncDisposableStack();
  const { page, accepted } = await hostedFixture(
    cleanup,
    databaseURL,
    activation,
    { serviceId, environmentId, ownerId: host.identity.id, projectId: 702 },
    channel,
  );
  await db.exec(`
      INSERT INTO "Projects" (id,name,"userId","createdBy","productionEnvironmentId")
      VALUES (702,'Shop','owner_shop','owner_shop','${environmentId}');
      INSERT INTO "ProjectServices" (id,"projectId",kind,name,"createdBy")
      VALUES ('${serviceId}',702,'backend','Shop <img src=x onerror=alert(1)>','owner_shop');
    `);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const open = page.getByRole("button", { name: /Domains for Shop/ });
  await open.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/Shop <img/)).toBeVisible();
  await expect(dialog.locator("img")).toHaveCount(0);
  await dialog.getByLabel("Domain name").fill("shop.customer.test");
  await dialog.getByRole("button", { name: "Add domain" }).click();
  await dialog.getByText("DNS record").click();
  const proof = await dialog.getByText(/^nmt-verification=/).innerText();
  const visitor = await page.context().newPage();
  const site = "https://shop.customer.test/";
  expect((await visitor.goto(site))?.status()).toBe(404);
  expect(accepted).toEqual([]);
  records!.set("_nmt.shop.customer.test", [
    "<script>untrusted record</script>",
    proof + "-wrong",
  ]);
  const verify = dialog.getByRole("button", { name: "Verify", exact: true });
  await verify.click();
  await expect(dialog.getByRole("status")).toHaveText("Verification failed");
  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload();
  await open.click();
  await expect(dialog.getByText(/Check the TXT record/)).toBeInViewport();
  await expect(dialog).not.toContainText("untrusted record");
  await expect(dialog.getByRole("link")).toHaveCount(0);
  records!.set("_nmt.shop.customer.test", [proof]);
  await verify.click();
  await expect(dialog.getByRole("status")).toHaveText("Ownership verified");
  await expect(
    dialog.getByRole("link", { name: "Open domain" }),
  ).toHaveAttribute("href", "https://shop.customer.test/");
  await page.reload();
  await open.click();
  await expect(dialog.getByRole("status")).toHaveText("Ownership verified");
  const deadline = dialog.getByText(/^Recheck by /);
  await expect(deadline).toBeVisible();
  const expiration = await deadline.locator("time").getAttribute("datetime");
  await dialog.getByText("DNS record").click();
  const verified = await dialog
    .locator("details time")
    .getAttribute("datetime");
  expect(Date.parse(expiration!) - Date.parse(verified!)).toBe(86_400_000);
  await dialog
    .getByRole("button", { name: "Check HTTPS" })
    .click({ timeout: 5000 });
  await expect(
    dialog.getByText("No public address is approved for this check."),
  ).toBeVisible();
  const opened = page.waitForEvent("popup");
  await dialog.getByRole("link", { name: "Open domain" }).click();
  const hosted = await opened;
  await expect(hosted.locator("body")).toHaveText(
    "Inventory on shop.customer.test via https",
  );
  expect(hosted.url()).toBe(site);
  expect(accepted).toContain("/");
  await hosted.close();

  // Age only this fixture's proof. The DNS record remains available for renewal.
  await db.exec(`
    UPDATE "DomainNames" SET "verifiedAt" = now() - interval '25 hours'
    WHERE domain = 'shop.customer.test'
  `);
  expect((await visitor.goto(site + "expired"))?.status()).toBe(404);
  expect(accepted).not.toContain("/expired");
  await page.reload();
  await open.click();
  await expect(dialog.getByRole("status")).toHaveText("Verification expired");
  await expect(deadline).toHaveCount(0);
  await expect(dialog.getByRole("link")).toHaveCount(0);
  await verify.click();
  await expect(dialog.getByRole("status")).toHaveText("Ownership verified");
  await expect(deadline).toBeVisible();
  expect((await visitor.goto(site + "renewed"))?.status()).toBe(200);
  expect(accepted).toContain("/renewed");

  // Prior usage leaves exactly one report. Public customer data still
  // counts when the path or request headers look like a health probe.
  await db.query(
    `UPDATE "PublicTransfers" SET bytes=4998750000 WHERE "serviceId"=$1`,
    [serviceId],
  );
  const measured = await visitor.evaluate(async () => {
    const started = performance.now();
    const response = await fetch("/report", {
      headers: { "x-nmt-health": "true" },
    });
    const body = await response.arrayBuffer();
    return { bytes: body.byteLength, elapsed: performance.now() - started };
  });
  expect(measured.bytes).toBe(1250000);
  expect(measured.elapsed).toBeGreaterThanOrEqual(1000);
  expect((await visitor.goto(site + "health"))?.status()).toBe(429);
  await expect(visitor.locator("body")).toContainText(
    "Monthly transfer limit reached",
  );
  const account = await page.context().newPage();
  await account.setViewportSize({ width: 375, height: 812 });
  await account.goto(origin + "/account");
  const limits = account.getByRole("region", { name: "Shared limits" });
  await expect(limits).toContainText("5 GB of 5 GB outbound per month");
  await limits.getByRole("button", { name: "Show bytes" }).click();
  await expect(limits).toContainText(
    "5,000,000,000 bytes of 5 GB outbound per month",
  );
  await account.reload();
  await expect(limits).toContainText("Monthly transfer limit reached");
  await expect(account.getByText("0 of 200 CU-hours used")).toBeVisible();
  await expect(account.getByText(/Compute is paused/)).toHaveCount(0);
  expect(
    await account.evaluate(() => document.documentElement.scrollWidth),
  ).toBe(375);
  // Move only the fixture's usage into the prior UTC month.
  await db.query(
    `UPDATE "PublicTransfers" SET "monthStart"="monthStart"-interval '1 month' WHERE "serviceId"=$1`,
    [serviceId],
  );
  expect((await visitor.goto(site + "recovered"))?.status()).toBe(200);
  await expect(visitor.locator("body")).toHaveText(
    "Inventory on shop.customer.test via https",
  );
  await account.reload();
  await expect(limits).toContainText("41 bytes of 5 GB outbound per month");
  await expect(limits).not.toContainText("Monthly transfer limit reached");
  await account.close();

  records!.clear();
  await dialog.getByRole("button", { name: "Recheck" }).click();
  await expect(dialog.getByRole("status")).toHaveText("Verification failed");
  await expect(dialog.getByRole("link")).toHaveCount(0);
  expect((await visitor.goto(site + "lost-proof"))?.status()).toBe(404);
  expect(accepted).not.toContain("/lost-proof");
  records!.set("_nmt.shop.customer.test", [proof]);
  await verify.click();
  await expect(dialog.getByRole("status")).toHaveText("Ownership verified");
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(dialog.getByText("shop.customer.test")).toHaveCount(0);
  expect((await visitor.goto(site + "revoked"))?.status()).toBe(404);
  expect(accepted).not.toContain("/revoked");
});
