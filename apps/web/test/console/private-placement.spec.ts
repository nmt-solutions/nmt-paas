import { expect } from "@playwright/test";
import { deliverWhileHeld, openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "placement",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(210_000);

test("an operator adds capacity for a queued task without changing its release or owner", async ({
  page,
  browser,
  consoleApp,
}) => {
  const { origin, db, host, tasks } = consoleApp;
  const refresh = await seed(db, host, 8000);
  const spareId = crypto.randomUUID();
  await db.query(
    `INSERT INTO "WorkloadNodes" (id,"ownerId",name,"hostId","publicKey","bundleDigest")
     VALUES ($1,'user_operator','South',repeat('4',64),$2,repeat('6',64))`,
    [spareId, host.spare.publicKey],
  );
  await db.exec(`
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (501,'Reports','job','user_capacity');
    INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed');
  `);
  host.workload.elapsed = () => 3600;
  host.spare.elapsed = () => 7200;
  host.releases.files = {
    "tasks/greet.ts":
      'import {task} from "@nmt/jobs"; export const greet = task({id:"greet",async run({name}){return {message:"Hello, "+name+"!"}}})',
  };
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  await button("Source for Reports").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Reports").click();
  await button("Publish job image").click();
  await expect(dialog.getByText(/^Current version 1/)).toBeVisible({
    timeout: 30000,
  });
  expect(host.workload.images.has(host.releases.digest)).toBe(true);
  expect(host.spare.images.size).toBe(0);

  await db.exec(`UPDATE "WorkloadNodes" SET
    "startedAt"=now()-interval '3 minutes', "finishedAt"=now()-interval '3 minutes'
    WHERE name='Private'`);
  await button("Run greet").click();
  await dialog.getByLabel("JSON input").fill('{"name":"Asha"}');
  await button("Submit run").click();
  const runs = dialog.getByRole("list", { name: "Recent runs" });
  const runId = await runs.locator("code").innerText();
  await deliverWhileHeld(consoleApp, runId);
  await page.reload();
  await button("Release Reports").click();
  await expect(runs).toContainText("greet · Queued · Version 1");
  expect(host.spare.vms.size).toBe(0);

  host.identity.id = "user_operator";
  host.permissions.add("admin");
  const operator = await browser.newPage({
    viewport: { width: 375, height: 812 },
  });
  try {
    await openConsole(operator, origin);
    await operator.goto(origin + "/admin");
    const nodes = operator.getByRole("region", { name: "Workload nodes" });
    await expect(nodes).toContainText("Preflight expired");
    await nodes.getByRole("button", { name: "Enroll" }).click();
    await operator.getByLabel("Authenticator code").fill("235711");
    await operator.getByRole("button", { name: "Verify", exact: true }).click();
    await expect(nodes).toContainText("Preflight passed");
    await operator.reload();
    await expect(nodes).toContainText("6.4 vCPU");
    host.releases.deferTaskResults = true;
    await tasks!.resume();
    await expect(runs).toContainText("greet · Running · Version 1", {
      timeout: 30000,
    });
    const [guest] = host.spare.vms.values();
    expect(guest?.nodeId).toBe(spareId);
    expect(guest?.ownerId).toBe("user_capacity");
    expect(guest?.release?.image).toBe(host.releases.digest);
    expect(host.spare.images.has(host.releases.digest)).toBe(true);
    expect(host.workload.vms.size).toBe(0);
    await refresh();
    await operator.reload();
    const south = nodes.getByRole("group", { name: "South" });
    await expect(south).toContainText("1 reservation");
    await expect(south).not.toContainText(runId);
    await expect(south).not.toContainText("user_capacity");
    expect(
      await operator.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
    host.releases.deferTaskResults = false;
    await expect(runs).toContainText("greet · Succeeded · Version 1", {
      timeout: 30000,
    });
    await expect(south).toContainText("No reservations", { timeout: 10000 });
    expect(host.spare.vms.size).toBe(0);
    expect(host.spare.durations.get(guest!.executionId)).toBe(7200);
    await operator.goto(origin + "/account");
    await expect(operator.getByText("0 of 200 CU-hours used")).toBeVisible();
  } finally {
    await operator.close();
  }
  await page.reload();
  await button("Release Reports").click();
  await expect(runs).toContainText(runId);
  await runs.getByText("Result", { exact: true }).click();
  await expect(runs.getByRole("region", { name: "Task result" })).toContainText(
    "Hello, Asha!",
  );
  await page.goto(origin + "/account");
  await page.reload();
  const usage = page.getByRole("region", { name: "Usage by project" });
  await usage.getByText("Shop", { exact: true }).click();
  await usage.getByRole("checkbox", { name: "Exact units" }).check();
  for (const label of ["Reports · Build", "Reports · Task"]) {
    await expect(
      usage.locator("dl > div").filter({ hasText: label }),
    ).toContainText("3,600,000");
  }
  await expect(usage).toContainText("7,200,000");
});
