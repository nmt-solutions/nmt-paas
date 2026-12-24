import { expect } from "@playwright/test";
import { seed } from "../console/capacity-fixture";
import { openConsole } from "../console/fixture";

type ConsoleApp = Parameters<typeof seed>;
export async function provision(
  page: import("@playwright/test").Page,
  db: ConsoleApp[0],
  host: ConsoleApp[1],
  origin: string,
  version = "18.6",
) {
  page.setDefaultTimeout(15_000);
  const refresh = await seed(db, host, 8000);
  await db.exec(
    `SELECT setval(pg_get_serial_sequence('"Projects"', 'id'), 1000)`,
  );
  await openConsole(page, origin);
  await page.getByRole("link", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Records");
  await page.getByRole("checkbox", { name: "Database" }).check();
  await page.getByRole("button", { name: "Create project" }).click();
  const project = page.getByRole("region", { name: "Records" });
  const hardware = project.getByRole("button", {
    name: "Hardware for Database",
  });
  const dialog = page.getByRole("dialog");
  const click = (name: string) =>
    dialog.getByRole("button", { name, exact: true }).click();
  await hardware.click();
  await click("Save hardware");
  await hardware.click();
  await click("Request start");
  await click("Provision PostgreSQL");
  await expect(dialog.getByText(`PostgreSQL ${version} running`)).toBeVisible({
    timeout: 30000,
  });
  await click("Show password");
  const password = await dialog.getByLabel("Consumer password").inputValue();
  await click("Hide password");
  const sql = host.postgres!;
  const guest = [...host.workload.vms.values()].find((vm) => vm.postgres)!;
  const { projectId, serviceId, environmentId, executionId, requestId } = guest;
  const scope = { environmentId, executionId, requestId };
  const path = `${origin}/api/projects/${projectId}/services/${serviceId}/postgres`;
  const command = (data: object) =>
    page.request.post(path, {
      headers: { Origin: origin },
      data: { ...scope, ...data },
    });

  const backups = dialog.getByText(/^Backups ·/);
  await expect(dialog.getByText("Backups · Verified")).toBeVisible({
    timeout: 30000,
  });
  await backups.click();

  const client = await sql.client("private", password);
  await client.query("CREATE TABLE records (id integer PRIMARY KEY)");
  await client.query("INSERT INTO records VALUES (1)");

  return {
    refresh,
    client,
    sql,
    guest,
    click,
    hardware,
    dialog,
    command,
    executionId,
    password,
    backups,
    scope,
    path,
  };
}
