import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "suspension",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test("exhaustion stops apps and a build across projects while keeping the owner's data and controls", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  test.setTimeout(180_000);
  const refresh = await seed(db, host, 16000);
  await db.exec(`
    INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed');
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (502,'Ledger','backend','user_capacity'),
           (502,'Records','database','user_capacity')`);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const status = dialog.getByRole("status");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  for (const name of ["Store", "Ledger", "Help"]) {
    await refresh();
    await button("Hardware for " + name).click();
    await button("Save hardware").click();
    await button("Source for " + name).click();
    await dialog.getByLabel("GitHub repository").selectOption("4567");
    await button("Save source").click();
    await button("Release " + name).click();
    host.releases.holdBuild = name === "Help";
    await button("Build and run").click();
    await expect(status).toHaveText(name === "Help" ? "Building" : "Running", {
      timeout: 30000,
    });
    await button("Close dialog").click();
  }
  const guests = [...host.workload.vms.values()];
  expect(guests.map((vm) => vm.workload).sort()).toEqual([
    "backend",
    "build",
    "frontend",
  ]);
  const frontend = guests.find((vm) => vm.workload === "frontend")!;
  const backend = guests.find((vm) => vm.workload === "backend")!;
  const endpoint = host.releases.url + "?service=" + frontend.serviceId;
  expect((await page.request.get(endpoint)).status()).toBe(200);
  host.loseReply.add(frontend.executionId);
  await db.exec(`
    UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"='user_capacity'`);
  await expect.poll(() => host.workload.vms.size, { timeout: 15000 }).toBe(0);
  expect((await page.request.get(endpoint)).status()).toBe(503);
  await page.goto(origin + "/account");
  const quota = page
    .getByRole("list", { name: "Notifications" })
    .getByRole("listitem")
    .filter({ hasText: "Compute allowance used up" });
  await expect(quota).toHaveCount(1);
  await expect(quota).toContainText("Email off");
  await expect(quota).not.toContainText("Email pending");
  await quota.getByRole("link", { name: "View allowance" }).click();
  await expect(
    page.getByRole("heading", { name: "Compare plans" }),
  ).toBeVisible();
  await page.goto(origin + "/projects");
  await button("Release Store").click();
  await expect(status).toHaveText("Recovery required");
  await expect(dialog).toContainText("Hardware remains held");
  await button("Check service").click();
  await expect(status).toHaveText("Compute allowance exhausted");
  await expect(button("Start service")).toHaveCount(0);
  await expect(button("Build and run")).toHaveCount(0);
  await expect(button("Build only")).toHaveCount(0);
  await dialog.getByText("Service details").click();
  await expect(dialog).toContainText(frontend.volumeId);
  await expect(dialog).toContainText("Desired running · Observed stopped");
  await button("Stop service").click();
  await expect(dialog).toContainText("Desired stopped · Observed stopped");
  await page.reload();
  for (const name of ["Ledger", "Help"]) {
    await button("Release " + name).click();
    await expect(status).toHaveText("Compute allowance exhausted");
    await expect(
      dialog.getByRole("link", { name: "View allowance" }),
    ).toHaveAttribute("href", "/account");
    await button("Close dialog").click();
  }
  // Restore the verified grant while the owner is away. No start request
  // should be necessary, and the interrupted build must not be replayed.
  await button("Connections for Ledger").click();
  await button("Allow Records").click();
  await expect(status).toHaveText("Saved · Not verified");
  await button("Close dialog").click();
  await refresh();
  await db.exec(`
    UPDATE "MonthlyComputeGrants" SET "includedMilliCuMs"="usedMilliCuMs"+3600000000
    WHERE "ownerId"='user_capacity'`);
  const api = host.releases.url + "?service=" + backend.serviceId;
  await page.reload();
  await button("Release Ledger").click();
  await expect(status).toHaveText("Waiting for a dependency");
  expect((await page.request.get(api)).status()).toBe(503);
  await button("Close dialog").click();
  await button("Connections for Ledger").click();
  await button("Revoke Records").click();
  await expect(status).toHaveText("Revoked");
  await button("Close dialog").click();
  await expect
    .poll(async () => (await page.request.get(api)).status(), {
      timeout: 15000,
    })
    .toBe(200);
  await page.reload();
  await button("Release Ledger").click();
  await expect(status).toHaveText("Running");
  await button("Close dialog").click();
  await button("Release Store").click();
  await expect(status).toHaveText("Service stopped");
  await button("Close dialog").click();
  expect((await page.request.get(endpoint)).status()).toBe(503);
  const [successor] = host.workload.vms.values();
  expect(successor!.volumeId).toBe(backend.volumeId);
  expect(successor!.release).toEqual(backend.release);
  expect(successor!.generation).toBe(backend.generation + 1);

  expect([...host.workload.vms.keys()]).toEqual([successor!.executionId]);
  await db.exec(`
    UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"='user_capacity'`);
  await expect.poll(() => host.workload.vms.size, { timeout: 15000 }).toBe(0);
  await button("Manage Shop").click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await button("Delete project").click();
  await expect(button("Release Store")).toHaveCount(0);
  await expect(button("Release Ledger")).toBeVisible();
  expect(host.workload.vms.size).toBe(0);

  // Advance only this fixture's single PostgreSQL session into the next
  // UTC grant. The coordinator must recover without an Account page visit.
  await refresh();
  await db.exec(`
    CREATE FUNCTION public.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql VOLATILE AS $$
        SELECT (date_trunc('month', pg_catalog.clock_timestamp() at time zone 'UTC')
          + interval '2 months' - interval '150 seconds') at time zone 'UTC'
      $$;
    SET search_path = public, pg_catalog;
    UPDATE "WorkloadNodes" SET "startedAt"=clock_timestamp(),"finishedAt"=clock_timestamp()`);
  await expect
    .poll(async () => (await page.request.get(api)).status(), {
      timeout: 15000,
    })
    .toBe(200);
  await page.reload();
  await button("Release Ledger").click();
  await expect(status).toHaveText("Running");
  expect([...host.workload.vms.values()]).toMatchObject([
    {
      volumeId: backend.volumeId,
      generation: backend.generation + 2,
      release: backend.release,
    },
  ]);

  // The next month ends with unused allowance. Stop within the original
  // shutdown window, then recover the same serving release without a click.
  const [funded] = host.workload.vms.values();
  const advance = async (instant: number) => {
    const timestamp = new Date(instant).toISOString();
    await db.exec(`
      CREATE OR REPLACE FUNCTION public.clock_timestamp() RETURNS timestamptz
        LANGUAGE sql VOLATILE AS $$ SELECT '${timestamp}'::timestamptz $$;
      UPDATE "WorkloadNodes" SET "startedAt"=clock_timestamp(),"finishedAt"=clock_timestamp()`);
  };
  await advance(funded!.expiresAt - 20000);
  await expect.poll(() => host.workload.vms.size).toBe(0);
  await expect(status).toHaveText("Waiting to restart");
  await advance(funded!.expiresAt + 1000);
  await expect
    .poll(async () => (await page.request.get(api)).status(), {
      timeout: 15000,
    })
    .toBe(200);
  await page.reload();
  await button("Release Ledger").click();
  await expect(status).toHaveText("Running");
  expect([...host.workload.vms.values()]).toMatchObject([
    {
      volumeId: backend.volumeId,
      generation: backend.generation + 3,
      release: backend.release,
    },
  ]);
});
