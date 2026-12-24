import { expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "appPlan",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test("paid expiry pauses an incompatible app without a dashboard visit and the owner reopens its data on Free", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  test.setTimeout(160000);
  page.setDefaultTimeout(15000);
  const refresh = await seed(db, host, 8000);
  await db.exec(`
    INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed');
    INSERT INTO "UserAccounts" ("ownerId",plan,"planExpiresOn")
    VALUES ('user_capacity','Starter',date_trunc('month',now() at time zone 'UTC') + interval '1 month');
  `);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const status = dialog.getByRole("status");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Hardware for Store").click();
  await dialog.getByLabel("CPU and memory").selectOption("standard-1g");
  await button("Save hardware").click();
  await button("Secrets for Store").click();
  await dialog.getByLabel("Secret name").fill("INSTALL_TOKEN");
  await dialog.getByLabel("Used by").selectOption("build");
  await dialog.getByLabel("Secret value").fill(randomUUID());
  await button("Save secret").click();
  await expect(button("Check INSTALL_TOKEN")).toBeVisible();
  await button("Close dialog").click();
  await button("Source for Store").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await button("Release Store").click();
  await refresh();
  await button("Build and run").click();
  await expect(status).toHaveText("Running", { timeout: 30000 });
  const [first] = host.workload.vms.values();
  const endpoint = host.releases.url + "?service=" + first!.serviceId + "&data";
  const marker = randomUUID();
  expect(
    (await page.request.post(endpoint, { data: JSON.stringify(marker) })).ok(),
  ).toBe(true);
  await button("Close dialog").click();
  await refresh();
  await db.exec(`
    CREATE FUNCTION public.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql VOLATILE AS $$ SELECT pg_catalog.clock_timestamp() + interval '1 month' $$;
    SET search_path = public, pg_catalog;
    UPDATE "WorkloadNodes" SET "startedAt"=clock_timestamp(),"finishedAt"=clock_timestamp()
  `);
  await expect.poll(() => host.workload.vms.size, { timeout: 15000 }).toBe(0);
  expect((await page.request.get(endpoint)).status()).toBe(503);
  await page.reload();
  await button("Release Store").click();
  await expect(status).toHaveText("Paused · Size unavailable on Free");
  await expect(button("Start service")).toHaveCount(0);
  await button("Close dialog").click();
  await page.getByRole("link", { name: "Account", exact: true }).click();
  const hardware = page.getByRole("region", { name: "Hardware" });
  await expect(hardware).toContainText("Size unavailable on Free");
  await expect(hardware).toContainText("Data retained");
  await hardware.getByText("Verified sizes", { exact: true }).click();
  await expect(hardware).toContainText("0.5 vCPU · 256 MB · 0.5 CU");
  await expect(hardware).not.toContainText("1 vCPU · 1 GB · 1 CU");
  await hardware.getByRole("link", { name: "Shop · Store" }).click();
  await button("Hardware for Store").click();
  await expect(dialog.getByLabel("CPU and memory")).toHaveValue("");
  await dialog.getByLabel("CPU and memory").selectOption("free-256");
  await button("Save hardware").click();
  await page.reload();
  expect(host.workload.vms.size).toBe(0);
  await button("Release Store").click();
  await button("Start service").click();
  await expect(status).toHaveText("Running", { timeout: 20000 });
  expect([...host.workload.vms.values()]).toMatchObject([
    {
      memoryBytes: 256000000,
      volumeId: first!.volumeId,
      generation: first!.generation + 1,
      release: { image: first!.release!.image },
    },
  ]);
  expect(await (await page.request.get(endpoint)).text()).toBe(marker);
});
