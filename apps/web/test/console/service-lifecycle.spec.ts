import { expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "lifecycle",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test("an owner can stop and start the same production version with its data intact", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  test.setTimeout(150000);
  const refreshCapacity = await seed(db, host, 8000);
  host.permissions.add("admin");
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed')`);
  await db.exec(`INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (501,'Ledger','backend','user_capacity')`);
  await openConsole(page, origin);
  host.permissions.clear();
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const status = dialog.getByRole("status");
  async function deploy(name: string) {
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
    await expect(status).toHaveText("Running", { timeout: 30000 });
  }

  await deploy("Store");
  const [initial] = host.workload.vms.values();
  const endpoint = (id: string) => host.releases.url + "?service=" + id;
  const result = () => page.request.get(endpoint(initial!.serviceId));
  const data = endpoint(initial!.serviceId) + "&data";
  const marker = randomUUID();
  expect(
    (await page.request.post(data, { data: JSON.stringify(marker) })).status(),
  ).toBe(200);
  expect(await (await result()).text()).toBe("Store at aaaaaaaa");
  const submission = () =>
    page.waitForRequest((req) => req.url().includes("project.controlService"));
  const submit = async (command: object) =>
    (
      await page.request.post(origin + "/api/trpc/project.controlService", {
        headers: { Origin: origin },
        data: { json: command },
      })
    ).status();

  // Access can change after the owner opens the dialog. Reject a stale
  // restart before removing the only guest that can serve the current image.
  await expect(button("Restart service")).toBeVisible();
  await db.exec(
    `UPDATE "GithubAppInstallations" SET "installationId"=458 WHERE "userId"='user_capacity'`,
  );
  const staleRestart = {
    projectId: 501,
    serviceId: initial!.serviceId,
    requestId: initial!.requestId,
    releaseId: initial!.release!.id,
    generation: initial!.generation,
    version: 0,
    operationId: randomUUID(),
    action: "restart",
  };
  expect(await submit(staleRestart)).toBe(409);
  await expect(button("Restart service")).toHaveCount(0);
  await expect(dialog).toContainText("GitHub access changed");
  await expect(button("Stop service")).toBeVisible();
  expect([...host.workload.vms.keys()]).toEqual([initial!.executionId]);
  expect(await (await result()).text()).toBe("Store at aaaaaaaa");
  await db.exec(
    `UPDATE "GithubAppInstallations" SET "installationId"=456 WHERE "userId"='user_capacity'`,
  );
  await expect(button("Restart service")).toBeVisible();

  const stopRequest = submission();
  await button("Stop service").click();
  await expect(status).toHaveText("Service stopped");
  const stopInput = (await stopRequest).postDataJSON()["0"].json;
  expect(await submit(stopInput)).toBe(200);
  expect(await submit({ ...stopInput, projectId: 2 })).toBe(404);
  expect(await submit({ ...stopInput, volumeId: randomUUID() })).toBe(400);
  await page.goto(origin + "/admin?audit=command");
  const history = page.getByRole("region", { name: "Audit history" });
  await expect(history.getByText("Service stop requested")).toHaveCount(1);
  await expect(history).not.toContainText("Service restart requested");
  await history.getByLabel("Event type").selectOption("secret");
  await expect(history).toContainText("Build worker");
  await expect(history).not.toContainText("INSTALL_TOKEN");
  await page.goto(origin + "/projects");
  await page.reload();
  await button("Release Store").click();
  await expect(status).toHaveText("Service stopped");
  const settled = dialog.getByText("Desired stopped · Observed stopped");
  await expect(settled).toBeHidden();
  await dialog.getByText("Service details").click();
  await expect(settled).toBeVisible();
  await dialog.getByText("Service details").click();
  expect((await result()).status()).toBe(503);
  expect(host.workload.vms.size).toBe(0);
  // Lose the owner's HTTP response after commit. Polling and a duplicate
  // submission must converge on the same request without a second start.
  await page.route(
    "**/api/trpc/project.controlService*",
    async (route) => {
      const saved = await route.fetch();
      expect(saved.ok()).toBe(true);
      await route.abort();
    },
    { times: 1 },
  );
  const startRequest = submission();
  await button("Start service").click();
  const startInput = (await startRequest).postDataJSON()["0"].json;
  await expect(status).toHaveText("Running", { timeout: 15000 });
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  expect(
    await Promise.all([
      submit(startInput),
      submit(startInput),
      submit(stopInput),
    ]),
  ).toEqual([200, 200, 200]);
  expect(await submit({ ...stopInput, operationId: randomUUID() })).toBe(409);
  expect(host.workload.vms.size).toBe(1);
  await expect(dialog).toContainText("Desired running");
  expect(await (await result()).text()).toBe("Store at aaaaaaaa");
  const [resumed] = host.workload.vms.values();
  expect(resumed!.executionId).not.toBe(initial!.executionId);
  expect(resumed!.generation).toBeGreaterThan(initial!.generation);
  expect(resumed!.volumeId).toBe(initial!.volumeId);
  expect(resumed!.release).toEqual(initial!.release);
  expect(await (await page.request.get(data)).text()).toBe(marker);

  // The old VM disappears, but management never receives its signed stop.
  host.workload.failure = "lost-stop";
  const restart = submission();
  await button("Restart service").click({ timeout: 4000 });
  await expect(status).toHaveText("Recovery required");
  const input = (await restart).postDataJSON()["0"].json;
  await page.reload();
  await button("Release Store").click();
  await expect(
    dialog.getByText("Desired running · Observed unknown"),
  ).toBeVisible();
  await expect(dialog).toContainText("Hardware remains held");
  await expect(dialog).toContainText("Restart pending");
  await expect(button("Retry stop")).toBeVisible();
  await expect(button("Restart service")).toHaveCount(0);
  await expect(button("Start service")).toHaveCount(0);
  expect((await result()).status()).toBe(503);
  expect(await submit(input)).toBe(200);
  expect(await submit({ ...input, action: "stop" })).toBe(404);
  expect(await submit({ ...input, operationId: randomUUID() })).toBe(409);
  expect(host.workload.vms.size).toBe(0);
  await button("Check service").click();
  await expect(status).toHaveText("Running", { timeout: 15000 });
  const [restarted] = host.workload.vms.values();
  expect(restarted!.generation).toBe(resumed!.generation + 1);
  expect(restarted!.volumeId).toBe(initial!.volumeId);
  expect(restarted!.executionId).not.toBe(resumed!.executionId);
  expect(await submit(input)).toBe(200);
  expect(await submit({ ...input, operationId: randomUUID() })).toBe(409);
  expect([...host.workload.vms.keys()]).toEqual([restarted!.executionId]);
  expect(await (await result()).text()).toBe("Store at aaaaaaaa");
  await dialog.getByText("Service details").click();
  await expect(dialog).toContainText(input.operationId);
  await expect(dialog).toContainText(restarted!.volumeId);
  await expect(dialog).toContainText(restarted!.executionId);
  expect(await (await page.request.get(data)).text()).toBe(marker);

  await button("Close dialog").click();
  await deploy("Ledger");
  const backend = Array.from(host.workload.vms.values()).find(
    (vm) => vm.workload === "backend",
  )!;
  const backendResponse = () => page.request.get(endpoint(backend.serviceId));
  expect(await (await backendResponse()).text()).toBe("Store at aaaaaaaa");
  expect(backend.volumeId).not.toBe(initial!.volumeId);
  await button("Close dialog").click();
  await button("Release Store").click();
  await button("Stop service").click();
  await expect(status).toHaveText("Service stopped");
  expect([...host.workload.vms.keys()]).toEqual([backend.executionId]);
  expect(await (await backendResponse()).text()).toBe("Store at aaaaaaaa");
  await button("Close dialog").click();
  await button("Release Ledger").click();
  host.releases.beforeReady = async () => {
    host.workload.failure = "lost-start";
  };
  await button("Restart service").click();
  await expect(status).toHaveText("Recovery required", { timeout: 15000 });
  await page.reload();
  await button("Release Ledger").click();
  await expect(dialog).toContainText("Desired running · Observed unknown");
  const [unconfirmed] = host.workload.vms.values();
  await dialog.getByText("Service details").click();
  await expect(dialog).toContainText(unconfirmed!.executionId);
  expect(unconfirmed!.volumeId).toBe(backend.volumeId);
  expect((await backendResponse()).status()).toBe(503);
  await button("Check service").click();
  await expect(status).toHaveText("Running");
  expect(await (await backendResponse()).text()).toBe("Store at aaaaaaaa");
  expect([...host.workload.vms.keys()]).toEqual([unconfirmed!.executionId]);

  // The owner can also choose to stop the unconfirmed start. That must
  // supersede the restart, even after the late original command is retried.
  await refreshCapacity();
  const retryRestart = submission();
  await button("Restart service").click();
  await expect(status).toHaveText("Recovery required", { timeout: 15000 });
  const restartInput = (await retryRestart).postDataJSON()["0"].json;
  const [pending] = host.workload.vms.values();
  expect(pending!.executionId).not.toBe(unconfirmed!.executionId);
  const cancelled = submission();
  await button("Stop service").click();
  await expect(dialog).toContainText("Desired stopped · Observed stopped");
  const cancelInput = (await cancelled).postDataJSON()["0"].json;
  expect(cancelInput.generation).toBe(pending!.generation);
  expect(cancelInput.requestId).toBe(pending!.requestId);
  expect(await submit(restartInput)).toBe(200);
  await page.reload();
  await button("Release Ledger").click();
  await expect(dialog).toContainText("Desired stopped · Observed stopped");
  await dialog.getByText("Service details").click();
  await expect(dialog).toContainText(cancelInput.operationId);
  await expect(dialog).toContainText(pending!.executionId);
  expect(host.workload.vms.size).toBe(0);
  host.releases.beforeReady = undefined;
  await button("Start service").click();
  await expect(status).toHaveText("Running", { timeout: 15000 });
  const [last] = host.workload.vms.values();
  expect(last!.volumeId).toBe(backend.volumeId);
  expect(await submit(cancelInput)).toBe(200);
  expect([...host.workload.vms.keys()]).toEqual([last!.executionId]);
  expect(await (await backendResponse()).text()).toBe("Store at aaaaaaaa");
  await button("Close dialog").click();
  await button("Release Store").click();
  await expect(dialog).toContainText("Desired stopped · Observed stopped");
  expect((await result()).status()).toBe(503);
  await expect(button("Start service")).toBeVisible();

  // The stopped service cannot reopen a release after its build inputs
  // change. The sibling must keep serving throughout.
  await button("Close dialog").click();
  await button("Secrets for Store").click();
  await dialog.getByLabel("Secret name").fill("BUILD_TOKEN");
  await dialog.getByLabel("Used by").selectOption("build");
  await dialog.getByLabel("Secret value").fill(randomUUID());
  await button("Save secret").click();
  await expect(button("Check BUILD_TOKEN")).toBeVisible();
  await button("Close dialog").click();
  await button("Release Store").click();
  await expect(dialog).toContainText(
    "Build secrets changed. Build a new release.",
  );
  await expect(dialog.getByText(/Build secrets changed/)).toHaveCount(1);
  await expect(button("Start service")).toHaveCount(0);
  expect([...host.workload.vms.keys()]).toEqual([last!.executionId]);
  expect(await (await backendResponse()).text()).toBe("Store at aaaaaaaa");
});
