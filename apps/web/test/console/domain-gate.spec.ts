import { expect } from "@playwright/test";
import { openConsole, signIn, test } from "./fixture";

test.setTimeout(120_000);

test("an owner can prepare proof without activating verification or publishing a route", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  const original = host.identity.id;
  host.identity.id = "domain_owner";
  await db.exec(`
    INSERT INTO "Projects" (id,name,"userId","createdBy")
    VALUES (701,'Books','domain_owner','domain_owner');
    INSERT INTO "ProjectServices" ("projectId",kind,name,"createdBy")
    VALUES (701,'frontend','Bookshelf','domain_owner'),
           (701,'job','Index','domain_owner'),
           (701,'database','Catalog','domain_owner');
  `);
  await openConsole(page, origin);
  host.identity.id = original;
  await page.goto(origin + "/projects");
  const open = page.getByRole("button", { name: "Domains for Bookshelf" });
  await expect(open).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole("button", { name: /Domains for/ })).toHaveCount(
    1,
  );
  await open.click();
  const dialog = page.getByRole("dialog");
  const input = dialog.getByLabel("Domain name");
  const add = dialog.getByRole("button", { name: "Add domain" });
  await input.fill("reserved.example.invalid");
  await add.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Use a domain you control",
  );
  await input.fill("Books.Customer.test");
  await add.click();
  await expect(dialog.getByRole("status")).toHaveText("Awaiting verification");
  await page.reload();
  await open.click();
  await expect(
    dialog.getByText("books.customer.test", { exact: true }),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Verify" })).toBeDisabled();
  await expect(dialog.getByText("Verification is paused.")).toBeVisible();
  await expect(dialog.getByRole("link")).toHaveCount(0);
  await dialog.getByText("DNS record").click();
  await expect(dialog.getByText("_nmt.books.customer.test")).toBeVisible();
  await expect(dialog.getByText(/^nmt-verification=/)).toBeVisible();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(dialog.getByText("books.customer.test")).toHaveCount(0);
});

test("management rejects conflicting forwarded origins", async ({
  page,
  consoleApp: { origin },
}) => {
  await openConsole(page, origin);
  for (const headers of [
    { "x-forwarded-host": "shop.customer.test" },
    { "x-forwarded-proto": "http,https" },
    { forwarded: "host=shop.customer.test" },
  ] as Record<string, string>[]) {
    const response = await page.request.get(origin + "/api/trpc/account.plan", {
      headers,
    });
    expect(response.status()).toBe(403);
  }
});

test("deployment output is text and imported names cannot create unchecked links", async ({
  page,
  consoleApp: { db, origin },
}) => {
  await db.exec(`
    INSERT INTO "AppDomains" ("appId",domain,env,"userId","createdBy")
    VALUES (1,'shop.customer.test@console.customer.test','production','user_owner','user_owner');
    UPDATE "DeploymentLogs" SET message='<img src=x onerror=alert(1)>'
    WHERE "deploymentId"=11 AND message='Build step 100';
  `);
  try {
    await signIn(page, origin);
    const logs = page.getByRole("region", { name: "Deployment logs" });
    await expect(logs).toContainText("<img src=x onerror=alert(1)>");
    await expect(logs.locator("img")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: /shop.customer.test/ }),
    ).toHaveCount(0);
  } finally {
    await db.exec(`
      DELETE FROM "AppDomains" WHERE "appId"=1 AND domain='shop.customer.test@console.customer.test';
      UPDATE "DeploymentLogs" SET message='Build step 100'
      WHERE "deploymentId"=11 AND message='<img src=x onerror=alert(1)>';
    `);
  }
});
