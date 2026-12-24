import { expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "resize",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test("resize preserves the serving image, data and independent sibling sizes", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  test.setTimeout(210000);
  const refreshCapacity = await seed(db, host, 8000);
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed')`);
  await db.exec(`INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (501,'Ledger','backend','user_capacity')`);
  await db.exec(`INSERT INTO "UserAccounts" ("ownerId",plan)
    VALUES ('user_capacity','Starter')`);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const status = dialog.getByRole("status");
  const submit = async (command: object) =>
    (
      await page.request.post(origin + "/api/trpc/project.controlService", {
        headers: { Origin: origin },
        data: { json: command },
      })
    ).status();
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
  const guest = (kind: string) =>
    [...host.workload.vms.values()].find((vm) => vm.workload === kind)!;
  const store = guest("frontend");
  const url = host.releases.url + "?service=" + store.serviceId;
  const marker = randomUUID();
  const write = await page.request.post(url + "&data", {
    data: JSON.stringify(marker),
  });
  expect(write.ok()).toBe(true);
  await button("Close dialog").click();
  await deploy("Ledger");
  const ledger = guest("backend");
  await button("Close dialog").click();
  await button("Release Store").click();
  await expect(button("Resize")).toBeVisible();
  await button("Resize").click();
  await dialog.getByLabel("New size").selectOption("standard-1g");
  // A plan change after selection must revoke the open offer too.
  await db.exec(
    `UPDATE "UserAccounts" SET plan='Free' WHERE "ownerId"='user_capacity'`,
  );
  await button("Resize app").click();
  await expect(dialog).toContainText(
    "No other size is available for this plan and volume.",
  );
  await expect(dialog.getByLabel("New size")).toHaveCount(0);
  expect(guest("frontend")).toEqual(store);
  expect(await (await page.request.get(url + "&data")).text()).toBe(marker);
  await db.exec(
    `UPDATE "UserAccounts" SET plan='Starter' WHERE "ownerId"='user_capacity'`,
  );
  await button("Resize").click();
  await button("Resize").click();
  await dialog.getByLabel("New size").selectOption("standard-1g");
  // The current two guests fit in 1,500m after platform reserve, but the
  // frontend would need another 500m. Leave both routes intact on refusal.
  host.workload.evidence.cpuMillicores = 2500;
  await refreshCapacity();
  await button("Resize app").click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Not enough host capacity",
  );
  expect(guest("frontend")).toEqual(store);
  expect(await (await page.request.get(url + "&data")).text()).toBe(marker);
  host.workload.evidence.cpuMillicores = 8000;
  await refreshCapacity();
  // A restored database may lack the original publisher evidence. Refuse
  // before touching the only writer, just as dispatch would refuse later.
  const publication = await db.query<{ proof: object }>(
    `UPDATE "ResourceStarts" SET execution=execution-'publication'
     WHERE "requestId"=$1 RETURNING release->'provenance'->'receipt' AS proof`,
    [store.release!.id],
  );
  await button("Resize app").click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Review the current release",
  );
  expect(
    await submit({
      projectId: 501,
      serviceId: store.serviceId,
      requestId: store.requestId,
      releaseId: store.release!.id,
      generation: store.generation,
      version: 0,
      operationId: randomUUID(),
      action: "restart",
    }),
  ).toBe(409);
  expect(guest("frontend")).toEqual(store);
  expect(await (await page.request.get(url + "&data")).text()).toBe(marker);
  await db.query(
    `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{publication}',$1)
     WHERE "requestId"=$2`,
    [JSON.stringify(publication.rows[0]!.proof), store.release!.id],
  );
  const usage = async (workload?: string) => {
    const response = await page.request.get(origin + "/api/trpc/account.plan");
    expect(response.ok()).toBe(true);
    const { usage } = (await response.json()).result.data.json;
    if (!workload) return usage.usedMilliCuMs;
    return (
      usage.projects[0].resources.find(
        (entry: { workload: string }) => entry.workload === workload,
      )?.usedMilliCuMs ?? 0
    );
  };
  // The backend keeps accruing independently. Freeze only the new size's
  // clock until its stop, so a duplicate resize would be observable.
  host.workload.elapsed = (scope, ms) =>
    scope.cpuMillicores === 1000 && scope.action !== "stop" ? 0 : ms;
  const request = page.waitForRequest((req) =>
    req.url().includes("project.controlService"),
  );
  await button("Resize app").click();
  const input = (await request).postDataJSON()["0"].json;
  await expect(
    dialog.getByText("1 vCPU · 1 GB · 1 CU", { exact: true }),
  ).toBeVisible({ timeout: 15000 });
  await expect(status).toHaveText("Running");
  await page.reload();
  await button("Release Store").click();
  await expect(
    dialog.getByText("1 vCPU · 1 GB · 1 CU", { exact: true }),
  ).toBeVisible();
  const resized = guest("frontend");
  expect(resized.executionId).not.toBe(store.executionId);
  expect(resized).toMatchObject({
    cpuMillicores: 1000,
    memoryBytes: 1_000_000_000,
    storageBytes: 256_000_000,
    volumeId: store.volumeId,
    release: store.release,
    generation: store.generation + 1,
  });
  expect(guest("backend")).toEqual(ledger);
  expect(host.workload.vms.size).toBe(2);
  const elapsed = host.workload.durations.get(store.executionId)!;
  expect(elapsed).toBeGreaterThan(0);
  expect(await Promise.all([submit(input), submit(input)])).toEqual([200, 200]);
  expect(await submit({ ...input, profileId: "free-256" })).toBe(404);
  expect(await submit({ ...input, operationId: randomUUID() })).toBe(409);
  expect(await submit({ ...input, volumeId: randomUUID() })).toBe(400);
  expect(await submit({ ...input, projectId: 2 })).toBe(404);
  expect(await usage("frontend")).toBe(500 * elapsed);
  expect(await (await page.request.get(url + "&data")).text()).toBe(marker);
  expect(await (await page.request.get(url)).text()).toBe("Store at aaaaaaaa");
  await button("Close dialog").click();
  await button("Hardware for Store").click();
  await expect(dialog).toContainText("Saved size · 1 vCPU · 1 GB · 1 CU");
  await button("Close dialog").click();
  await button("Release Store").click();
  await button("Stop service").click();
  await expect(status).toHaveText("Service stopped");
  const secondSpan = host.workload.durations.get(resized.executionId)!;
  expect(secondSpan).toBeGreaterThan(0);
  expect(await usage("frontend")).toBe(500 * elapsed + 1000 * secondSpan);

  // The backend must recover its own disk without waking the frontend.
  await refreshCapacity();
  const backend = host.releases.url + "?service=" + ledger.serviceId;
  const otherMarker = randomUUID();
  expect(
    (
      await page.request.post(backend + "&data", {
        data: JSON.stringify(otherMarker),
      })
    ).ok(),
  ).toBe(true);
  await button("Close dialog").click();
  await button("Release Ledger").click();
  host.releases.failServiceStart = true;
  await button("Resize").click();
  await dialog.getByLabel("New size").selectOption("standard-1g");
  await button("Resize app").click();
  await expect(status).toHaveText("Resize failed", { timeout: 15000 });
  await page.reload();
  await button("Release Ledger").click();
  await expect(status).toHaveText("Resize failed");
  await expect(dialog).toContainText("Desired running · Observed stopped");
  await expect(dialog).toContainText("Start service to use the previous size");
  expect(host.workload.vms.size).toBe(0);
  expect((await page.request.get(backend)).status()).toBe(503);
  host.releases.failServiceStart = false;
  await button("Start service").click();
  await expect(status).toHaveText("Running", { timeout: 15000 });
  expect(guest("backend")).toMatchObject({
    volumeId: ledger.volumeId,
    memoryBytes: 256_000_000,
    cpuMillicores: 500,
    release: ledger.release,
    generation: ledger.generation + 2,
  });
  expect(await (await page.request.get(backend + "&data")).text()).toBe(
    otherMarker,
  );
  expect((await page.request.get(url)).status()).toBe(503);
  expect(host.workload.vms.size).toBe(1);

  const recovered = guest("backend");
  host.workload.elapsed = (scope, ms) => (scope.action === "stop" ? ms : 0);
  const used = await usage();
  await refreshCapacity();
  await button("Resize").click();
  await dialog.getByLabel("New size").selectOption("standard-1g");
  await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"-1
    WHERE "ownerId"='user_capacity'`);
  await button("Resize app").click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Not enough compute allowance",
  );
  expect(guest("backend")).toEqual(recovered);
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=$1 WHERE "ownerId"='user_capacity'`,
    [used],
  );

  // Losing a stop reply must not start a second writer. Withdraw the resize
  // before recovering that exact receipt, then retry the original request.
  const lost = page.waitForRequest((req) =>
    req.url().includes("project.controlService"),
  );
  host.workload.failure = "lost-stop";
  await button("Resize app").click();
  const cancelled = (await lost).postDataJSON()["0"].json;
  await expect(status).toHaveText("Recovery required");
  await page.reload();
  await button("Release Ledger").click();
  await expect(dialog).toContainText("Resize pending");
  await expect(dialog).toContainText("Hardware remains held");
  expect(await usage()).toBe(used);
  expect(host.workload.vms.size).toBe(0);
  await button("Cancel resize").click();
  await expect(dialog).toContainText("Desired stopped · Observed unknown");
  await button("Check service").click();
  await expect(status).toHaveText("Service stopped");
  expect(await submit(cancelled)).toBe(200);
  await page.reload();
  await button("Release Ledger").click();
  await expect(dialog).toContainText("Desired stopped · Observed stopped");
  expect(host.workload.vms.size).toBe(0);
  expect(await usage()).toBe(
    used + 500 * host.workload.durations.get(recovered.executionId)!,
  );
  await button("Start service").click();
  await expect(status).toHaveText("Running", { timeout: 15000 });
  expect(guest("backend").memoryBytes).toBe(256_000_000);
  await button("Resize").click();
  await dialog.getByLabel("New size").selectOption("standard-1g");
  host.releases.beforeReady = async () => {
    host.workload.failure = "lost-start";
  };
  await page.route(
    "**/api/trpc/project.controlService*",
    async (route) => {
      expect((await route.fetch()).ok()).toBe(true);
      await route.abort();
    },
    { times: 1 },
  );
  await button("Resize app").click();
  await expect(status).toHaveText("Recovery required", { timeout: 15000 });
  const pending = guest("backend");
  expect(pending.memoryBytes).toBe(1_000_000_000);
  expect(pending.volumeId).toBe(ledger.volumeId);
  expect((await page.request.get(backend)).status()).toBe(503);
  await page.reload();
  await button("Release Ledger").click();
  await button("Check service").click();
  await expect(status).toHaveText("Running");
  await expect(dialog).toContainText("1 vCPU · 1 GB · 1 CU");
  expect([...host.workload.vms.keys()]).toEqual([pending.executionId]);
  expect(await (await page.request.get(backend + "&data")).text()).toBe(
    otherMarker,
  );
  await refreshCapacity();
  host.releases.beforeReady = undefined;
  await button("Resize").click();
  await dialog.getByLabel("New size").selectOption("free-256");
  // Capacity can shrink while we are awaiting the first writer's proof.
  // Once it returns, retry the selected size even though the previous one
  // remains the saved choice until readiness.
  host.workload.failure = "lost-stop";
  await button("Resize app").click();
  await expect(status).toHaveText("Recovery required");
  host.workload.evidence.cpuMillicores = 1500;
  await refreshCapacity();
  await button("Check service").click();
  await expect(status).toHaveText("Waiting for capacity");
  expect(host.workload.vms.size).toBe(0);
  host.workload.evidence.cpuMillicores = 8000;
  await refreshCapacity();
  await expect(
    dialog.getByText("0.5 vCPU · 256 MB · 0.5 CU", { exact: true }),
  ).toBeVisible({ timeout: 15000 });
  await expect(status).toHaveText("Running");
  expect(guest("backend")).toMatchObject({
    cpuMillicores: 500,
    memoryBytes: 256_000_000,
    volumeId: ledger.volumeId,
    release: ledger.release,
    generation: pending.generation + 1,
  });
  expect(host.workload.vms.size).toBe(1);
  expect(await (await page.request.get(backend + "&data")).text()).toBe(
    otherMarker,
  );
  await button("Close dialog").click();
  await button("Release Store").click();
  await expect(dialog).toContainText("Desired stopped · Observed stopped");
  await expect(dialog).toContainText("1 vCPU · 1 GB · 1 CU");

  // Saving a new size while stopped must not start a writer. An explicit
  // start must still reopen the original volume at the selected size.
  await refreshCapacity();
  const runningLedger = guest("backend");
  // Another environment's newer receipt cannot change production storage.
  await db.query(
    `INSERT INTO "ResourceStarts"
      ("ownerId","requestId","projectId","environmentId","serviceId",workload,
       hardware,state,deadline,plan,execution)
     SELECT "ownerId",$1,"projectId",$2,"serviceId",workload,
       jsonb_set(hardware,'{storageBytes}','1000000000'),'released',deadline,plan,
       jsonb_build_object('production','serving','state','stopped',
         'generation',100,'retainedVolumeId',$3::text)
     FROM "ResourceStarts" WHERE "requestId"=$4`,
    [randomUUID(), randomUUID(), randomUUID(), resized.requestId],
  );
  await button("Close dialog").click();
  await button("Hardware for Store").click();
  await dialog.getByLabel("CPU and memory").selectOption("free-256");
  await expect(
    dialog.getByLabel("Persistent data").locator("option"),
  ).toHaveCount(1);
  await expect(dialog.getByLabel("Persistent data")).toHaveValue("256000000");
  const differentVolume = await page.request.post(
    origin + "/api/trpc/project.saveHardware",
    {
      headers: { Origin: origin },
      data: {
        json: {
          projectId: 501,
          serviceId: store.serviceId,
          profileId: "free-256",
          catalogVersion: input.catalogVersion,
          storageBytes: 1_000_000_000,
        },
      },
    },
  );
  expect(differentVolume.status()).toBe(400);
  await button("Save hardware").click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await button("Release Store").click();
  await expect(dialog).toContainText("Desired stopped · Observed stopped");
  expect([...host.workload.vms.keys()]).toEqual([runningLedger.executionId]);
  await expect(dialog).toContainText("0.5 vCPU · 256 MB · 0.5 CU");
  const staleStart = {
    projectId: 501,
    serviceId: store.serviceId,
    requestId: resized.requestId,
    releaseId: store.release!.id,
    generation: resized.generation,
    version: input.version + 2,
    operationId: randomUUID(),
    action: "start",
  };
  expect(await submit(staleStart)).toBe(409);
  const start = page.waitForRequest((req) =>
    req.url().includes("project.controlService"),
  );
  await button("Start service").click();
  const startCommand = (await start).postDataJSON()["0"].json;
  await expect(status).toHaveText("Running", { timeout: 15000 });
  expect(await submit(startCommand)).toBe(200);
  expect(await submit({ ...startCommand, startSize: undefined })).toBe(404);
  expect(guest("frontend")).toMatchObject({
    cpuMillicores: 500,
    memoryBytes: 256_000_000,
    volumeId: store.volumeId,
    release: store.release,
  });
  expect(await (await page.request.get(url + "&data")).text()).toBe(marker);
  expect(guest("backend")).toEqual(runningLedger);
});
