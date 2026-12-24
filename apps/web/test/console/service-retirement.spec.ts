import { expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "retirement",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test("retire one service, recover a lost stop and keep the sibling serving the shared image", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  test.setTimeout(180000);
  const refreshCapacity = await seed(db, host, 8000);
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed');
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (501,'Ledger','backend','user_capacity')`);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const shop = page.getByRole("region", { name: "Shop" });

  async function deploy(name: string, kind: string) {
    await refreshCapacity();
    await button("Hardware for " + name).click();
    await button("Save hardware").click();
    await button("Secrets for " + name).click();
    await dialog.getByLabel("Secret name").fill("INSTALL_TOKEN");
    await dialog.getByLabel("Used by").selectOption("build");
    await dialog.getByLabel("Secret value").fill(randomUUID());
    await button("Save secret").click();
    await expect(button("Check INSTALL_TOKEN")).toBeVisible();
    await button("Close dialog").click();
    await button("Source for " + name).click();
    await dialog.getByLabel("GitHub repository").selectOption("4567");
    await button("Save source").click();
    await expect(dialog).toBeHidden();
    await button("Release " + name).click();
    await button("Build and run").click();
    await expect(dialog.getByRole("status")).toHaveText("Running", {
      timeout: 30000,
    });
    await button("Close dialog").click();
    const guest = [...host.workload.vms.values()].find(
      (vm) => vm.workload === kind,
    )!;
    const url = host.releases.url + "?service=" + guest.serviceId;
    const marker = randomUUID();
    const saved = await page.request.post(url + "&data", {
      data: JSON.stringify(marker),
    });
    expect(saved.ok()).toBe(true);
    return { guest, url, marker };
  }

  const store = await deploy("Store", "frontend");
  const ledger = await deploy("Ledger", "backend");
  expect(store.guest.release!.image).toBe(ledger.guest.release!.image);
  const usage = async () => {
    const response = await page.request.get(origin + "/api/trpc/account.plan");
    const { usage } = (await response.json()).result.data.json;
    return (
      usage.projects[0].resources.find(
        (row: { workload: string }) => row.workload === "frontend",
      )?.usedMilliCuMs ?? 0
    );
  };
  await expect(button("Retire Store")).toBeVisible();
  await button("Retire Store").click();
  await expect(dialog).toContainText("Retire Store?");
  await expect(dialog).toContainText("Stored data is kept");
  await button("Cancel").click();
  expect(await (await page.request.get(store.url)).text()).toBe(
    "Store at aaaaaaaa",
  );

  await refreshCapacity();
  host.releases.holdBuild = true;
  await button("Release Store").click();
  await button("Build only").click();
  await expect(dialog.getByRole("status")).toHaveText("Building", {
    timeout: 20000,
  });
  await button("Close dialog").click();
  expect(
    [...host.workload.vms.values()].some(
      (vm) => vm.workload === "build" && vm.serviceId === store.guest.serviceId,
    ),
  ).toBe(true);

  await button("Retire Store").click();
  host.tunnel.unreachable.add(store.guest.executionId);
  // The build can stop and the sibling can renew during recovery.
  const before = await usage();
  await button("Retire service").click();
  await expect(shop).toContainText("Stop unconfirmed");
  await page.reload();
  await expect(shop).toContainText("Hardware remains held");
  await expect(button("Release Store")).toHaveCount(0);
  await expect(button("Hardware for Store")).toHaveCount(0);
  expect(host.workload.vms.has(store.guest.executionId)).toBe(true);
  expect((await page.request.get(store.url)).status()).toBe(503);
  expect(
    (
      await page.request.get(
        origin +
          "/api/projects/501/services/" +
          store.guest.serviceId +
          "/secrets",
      )
    ).status(),
  ).toBe(404);
  expect(host.workload.vms.size).toBe(2);
  host.tunnel.unreachable.delete(store.guest.executionId);
  host.loseReply.add(store.guest.executionId);
  await button("Retry cleanup for Store").click();
  await expect(button("Retry cleanup for Store")).toBeEnabled();
  await expect
    .poll(() => [...host.workload.vms.keys()])
    .toEqual([ledger.guest.executionId]);
  await page.reload();
  await expect(shop).toContainText("Stop unconfirmed");
  expect([...host.workload.vms.keys()]).toEqual([ledger.guest.executionId]);
  expect(await usage()).toBe(before);
  expect(await (await page.request.get(ledger.url)).text()).toBe(
    "Store at aaaaaaaa",
  );
  await shop.getByRole("button", { name: "Add service" }).click();
  await expect(
    dialog.getByRole("checkbox", { name: "Frontend" }),
  ).toBeDisabled();
  await button("Close dialog").click();

  // Commit the retry, then lose the browser response too.
  await page.route(
    "**/api/trpc/project.retireService*",
    async (route) => {
      expect((await route.fetch()).ok()).toBe(true);
      await route.abort();
    },
    { times: 1 },
  );
  await page.setViewportSize({ width: 375, height: 780 });
  await button("Retry cleanup for Store").click();
  await expect(
    shop.getByText("Retired services", { exact: false }),
  ).toBeVisible();
  await page.reload();
  await shop.getByText("Retired services", { exact: false }).click();
  await expect(shop.getByText("Cleanup complete")).toBeVisible();
  await expect(button("Retry cleanup for Store")).toHaveCount(0);
  expect(await host.releases.retainedData(store.guest)).toBe(store.marker);
  const duration = host.workload.durations.get(store.guest.executionId)!;
  expect(duration).toBeGreaterThan(0);
  expect(await usage()).toBe(duration * 500);
  expect(await (await page.request.get(ledger.url + "&data")).text()).toBe(
    ledger.marker,
  );
  expect(await (await page.request.get(ledger.url)).text()).toBe(
    "Store at aaaaaaaa",
  );
  expect([...host.workload.vms.keys()]).toEqual([ledger.guest.executionId]);
  await shop.getByRole("button", { name: "Add service" }).click();
  await expect(
    dialog.getByRole("checkbox", { name: "Frontend" }),
  ).toBeEnabled();
  await dialog.getByRole("checkbox", { name: "Frontend" }).check();
  await dialog.getByLabel("Frontend name").fill("New shop");
  await button("Save").click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(button("Hardware for New shop")).toBeVisible();
  await expect(button("Release Ledger")).toBeVisible();
  expect((await page.request.get(store.url)).status()).toBe(503);

  // A fresh service in the same slot gets a new disk. Retirement during
  // recovery supersedes a restart even when its stop really succeeded.
  host.releases.holdBuild = false;
  const replacement = await deploy("New shop", "frontend");
  expect(replacement.guest.serviceId).not.toBe(store.guest.serviceId);
  expect(replacement.guest.volumeId).not.toBe(store.guest.volumeId);
  await button("Release New shop").click();
  host.loseReply.add(replacement.guest.executionId);
  const submission = page.waitForRequest((request) =>
    request.url().includes("project.controlService"),
  );
  await button("Restart service").click();
  await expect(dialog.getByRole("status")).toHaveText("Recovery required");
  const command = (await submission).postDataJSON()["0"].json;
  await button("Close dialog").click();
  await button("Retire New shop").click();
  await button("Retire service").click();
  await expect(shop.getByText("Retired services (2)")).toBeVisible();
  await page.reload();
  const replay = await page.request.post(
    origin + "/api/trpc/project.controlService",
    {
      headers: { Origin: origin },
      data: { json: command },
    },
  );
  expect(replay.status()).toBe(404);
  await shop.getByText("Retired services (2)").click();
  await expect(shop.getByText("Cleanup complete")).toHaveCount(2);
  expect((await page.request.get(replacement.url)).status()).toBe(503);
  expect(await host.releases.retainedData(replacement.guest)).toBe(
    replacement.marker,
  );
  expect(await host.releases.retainedData(store.guest)).toBe(store.marker);
  expect(await (await page.request.get(ledger.url + "&data")).text()).toBe(
    ledger.marker,
  );
  expect([...host.workload.vms.keys()]).toEqual([ledger.guest.executionId]);
});
