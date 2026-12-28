import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { pushClient } from "./push-client";

test.use({
  integrations: "emptyFleet",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(120_000);

test("manual releases and signed pushes can wait for the first worker", async ({
  page,
  request,
  consoleApp,
}) => {
  const { host, db, origin } = consoleApp;
  host.identity.id = "user_empty_fleet";
  await db.exec(`
    INSERT INTO "Projects" (id,name,"userId","createdBy")
      VALUES (607,'Shop','user_empty_fleet','user_empty_fleet');
    INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
      VALUES ('user_empty_fleet','user_empty_fleet',456,'completed');
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
      VALUES (607,'Store','frontend','user_empty_fleet');
  `);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Hardware for Store").click();
  await expect(dialog.getByRole("alert")).toContainText("We’re at capacity.");
  await button("Save hardware").click();
  await button("Source for Store").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Deployments paused")).toHaveCount(0);
  await button("Release Store").click();
  await button("Build and run").click();
  await expect(dialog.getByRole("status")).toHaveText("Waiting for capacity");
  await expect(dialog.getByRole("alert")).toContainText("We’re at capacity.");
  await db.exec(`UPDATE "ResourceStarts" SET deadline=now()-interval '1 second'
    WHERE "projectId"=607 AND state='waiting'`);
  await page.reload();
  await button("Release Store").click();
  await expect(dialog.getByRole("status")).toHaveText("Wait expired");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await button("Close dialog").click();

  const push = pushClient(request, consoleApp);
  const commit = "b".repeat(40);
  await consoleApp.setBranchHead(commit);
  expect((await push(commit)).status()).toBe(202);
  await page.reload();
  await button("Release Store").click();
  await expect(dialog.getByRole("alert")).toContainText("We’re at capacity.");
  await expect(dialog.getByRole("status")).toHaveText("Waiting for capacity");
  const holds =
    await db.query(`SELECT state, reason, "nodeId", allocation, execution
    FROM "ResourceStarts" WHERE "projectId"=607 AND state='waiting'`);
  expect(holds.rows).toEqual([
    {
      state: "waiting",
      reason: "host",
      nodeId: null,
      allocation: null,
      execution: null,
    },
  ]);
  expect(host.workload.vms.size).toBe(0);
  await button("Cancel build").click();
  await expect(dialog.getByRole("status")).toHaveText("Build cancelled");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
});
