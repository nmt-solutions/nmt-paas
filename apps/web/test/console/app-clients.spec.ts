import { expect } from "@playwright/test";
import { command } from "../../tests/owner-command.mjs";
import { seed } from "./capacity-fixture";
import { openConsole, ownerConnection, test } from "./fixture";

test.use({
  integrations: "appClients",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test("only the acknowledged replacement reaches the serving slot", async ({
  page,
  consoleApp,
}) => {
  test.setTimeout(150_000);
  const { db, host, origin } = consoleApp;
  const refresh = await seed(db, host, 8000);
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed')`);
  await openConsole(page, origin);
  const credentials = await ownerConnection(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const served = async () => (await page.request.get(host.releases.url)).text();
  await button("Hardware for Store").click();
  await button("Save hardware").click();
  await button("Secrets for Store").click();
  await dialog.getByLabel("Secret name").fill("INSTALL_TOKEN");
  await dialog.getByLabel("Used by").selectOption("build");
  await dialog.getByLabel("Secret value").fill(crypto.randomUUID());
  await button("Save secret").click();
  await expect(button("Check INSTALL_TOKEN")).toBeVisible();
  await button("Close dialog").click();
  await button("Source for Store").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Store").click();
  await button("Build and run").click();
  const status = dialog.getByRole("status");
  await expect(status).toHaveText("Running", { timeout: 30000 });
  expect(await served()).toBe("Store at aaaaaaaa");

  await button("Close dialog").click();
  const commit = "b".repeat(40);
  await consoleApp.setBranchHead(commit);
  await button("Source for Store").click();
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Store").click();
  await dialog.getByText("CLI and SDK").click();
  const service = await dialog.getByLabel("Service ID").innerText();
  const id = crypto.randomUUID();
  const apply = (...flags: string[]) =>
    command("apply", ["501", service, id, commit, ...flags], credentials);
  const prompt = await apply();
  expect(prompt.code).toBe(2);
  const { decision, review, warnings } = JSON.parse(prompt.stdout);
  expect(decision).toBe("acknowledge");
  await expect(dialog).toContainText(warnings[0]);
  await expect(button("Build and replace")).toBeDisabled();
  expect((await apply("--force", review)).code).toBe(1);
  expect(await served()).toBe("Store at aaaaaaaa");
  await refresh();
  const replace = () => apply("--acknowledge", review);
  expect((await replace()).code).toBe(0);
  await expect(dialog).toContainText("Serving bbbbbbbb", { timeout: 35000 });
  await expect(status).toHaveText("Running", { timeout: 30000 });
  await page.reload();
  await button("Release Store").click();
  await dialog.getByText("Provenance").click();
  await expect(dialog).toContainText("Change acknowledged");
  await expect(dialog).toContainText(id);
  expect(JSON.parse((await replace()).stdout)).toMatchObject({
    requestId: id,
    state: "released",
    outcome: "published",
    status: "Running",
    buildOnly: false,
  });
  expect(await served()).toBe("Store at bbbbbbbb");
  expect(host.workload.vms.size).toBe(1);
});
