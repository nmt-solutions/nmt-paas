import { expect } from "@playwright/test";
import { openConsole, test } from "../console/fixture";
import { seed } from "../console/capacity-fixture";

test.use({
  integrations: "serviceCombinations",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(240_000);

const services = ["Frontend", "Backend", "Database", "Job service"];
const selections: string[][] = [[]];
for (const service of services) {
  selections.push(...selections.map((selected) => [...selected, service]));
}

let refreshCapacity: () => Promise<void>;
test.beforeAll(async ({ consoleApp: { db, host } }) => {
  // Stopping keeps all 16 app disks and eight PG volumes. Their data,
  // filesystem and PG reserves need about 31 GB across these owners.
  // The simulated Free pool gets 25% of (180 GB available - 30 GB reserve).
  host.workload.evidence.diskBytes = 200_000_000_000;
  host.workload.evidence.diskAvailableBytes = 180_000_000_000;
  refreshCapacity = await seed(db, host, 12_000);
  // The shared fixture inserts its initial projects with explicit IDs.
  await db.exec(
    `SELECT setval(pg_get_serial_sequence('"Projects"', 'id'), 30000)`,
  );
});

for (const selected of selections) {
  const combination = selected.join(" + ") || "empty";

  test(`service combination: ${combination}`, async ({
    page,
    consoleApp: { host, db, origin, tasks },
  }) => {
    // A fresh owner keeps the creation rate and storage limits in effect.
    const owner = "user_mix_" + selected.map((name) => name[0]).join("");
    host.identity.id = owner;
    if (selected.some((name) => name !== "Database")) {
      await db.query(
        `INSERT INTO "GithubAppInstallations" ("userId", "createdBy", "installationId", state)
         VALUES ($1, $1, 456, 'completed')`,
        [owner],
      );
    }
    await openConsole(page, origin);
    await page.getByRole("link", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Orchard");
    for (const name of selected) {
      await page.getByRole("checkbox", { name, exact: true }).check();
      await page.getByLabel(name + " name").fill("My " + name);
    }
    await page.getByRole("button", { name: "Create project" }).click();
    const card = page.getByRole("region", { name: "Orchard" });
    await expect(card).toBeVisible({ timeout: 15_000 });

    const dialog = page.getByRole("dialog");
    const click = (name: string) =>
      dialog
        .getByRole("button", { name, exact: true })
        .click({ timeout: 15_000 });
    const hardware = (name: string) =>
      card.getByRole("button", { name: "Hardware for My " + name });
    await test.step("Save each size and check singleton slots after reload", async () => {
      for (const name of selected) {
        await hardware(name).click();
        await click("Save hardware");
        await expect(dialog).toBeHidden();
      }

      await page.reload();
      await expect(card.getByText("Production", { exact: true })).toHaveCount(
        1,
      );
      await expect(card.getByText("Not running")).toHaveCount(selected.length);
      if (selected.length === 0) {
        await expect(card.getByText("No services yet")).toBeVisible();
      }
      for (const name of services) {
        const present = selected.includes(name);
        await expect(hardware(name)).toHaveCount(present ? 1 : 0);
        await expect(
          card.getByRole("button", { name: "Source for My " + name }),
        ).toHaveCount(present && name !== "Database" ? 1 : 0);
        if (present) {
          await hardware(name).click();
          await expect(dialog.getByText(/Saved size/)).toBeVisible();
          await click("Close dialog");
        }
      }
      await card.getByRole("button", { name: "Add service" }).click();
      for (const name of services) {
        await expect(
          dialog.getByRole("checkbox", { name, exact: true }),
        ).toBeEnabled({
          enabled: name === "Job service" || !selected.includes(name),
        });
      }
      expect(host.workload.vms.size).toBe(0);
      await click("Close dialog");
    });

    let password = "";
    if (selected.includes("Database")) {
      await test.step("Commit a row before releasing any code", async () => {
        await refreshCapacity();
        await hardware("Database").click();
        await click("Request start");
        await click("Provision PostgreSQL");
        await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible({
          timeout: 30_000,
        });
        await click("Show password");
        password = await dialog.getByLabel("Consumer password").inputValue();
        await click("Hide password");
        const client = await host.postgres!.client("private", password);
        try {
          await client.query("CREATE TABLE orders (id integer PRIMARY KEY)");
          await client.query("INSERT INTO orders VALUES (73)");
        } finally {
          await client.end();
        }
        await click("Close dialog");
      });
    }

    const serving = new Map<string, string>();
    const release = (name: string) =>
      card.getByRole("button", { name: "Release My " + name });
    for (const name of selected) {
      if (name === "Database") continue;
      await test.step("Release " + name, async () => {
        await refreshCapacity();
        const job = name === "Job service";
        host.releases.files = job
          ? {
              "tasks/greet.ts": `import { task } from "@nmt/jobs";
              export const report = task({
                id: "report",
                run() { return "Report ready"; }
              });`,
            }
          : {};
        await card
          .getByRole("button", { name: "Source for My " + name })
          .click();
        await dialog.getByLabel("GitHub repository").selectOption("4567");
        await click("Save source");
        await expect(dialog).toBeHidden();
        await release(name).click();
        if (job) {
          await click("Publish job image");
          await expect(dialog.getByText(/^Current version 1/)).toBeVisible({
            timeout: 30_000,
          });
          await click("Run report");
          await click("Submit run");
          const runs = dialog.getByRole("list", { name: "Recent runs" });
          await expect(runs).toContainText("report · Queued · Version 1");
          await tasks!.resume();
          await expect(runs).toContainText("report · Succeeded · Version 1", {
            timeout: 45_000,
          });
          await tasks!.pause();
        } else {
          await click("Build and run");
          await expect(dialog.getByRole("status")).toHaveText("Running", {
            timeout: 30_000,
          });
          const guest = [...host.workload.vms.values()].find(
            (vm) => vm.workload === name.toLowerCase(),
          )!;
          serving.set(name, host.releases.url + "?service=" + guest.serviceId);
        }
        await click("Close dialog");
      });
    }

    await page.reload();
    if (selected.includes("Job service")) {
      await release("Job service").click();
      const runs = dialog.getByRole("list", { name: "Recent runs" });
      await expect(runs).toContainText("report · Succeeded · Version 1");
      await runs.getByText("Result", { exact: true }).click();
      await expect(
        runs.getByRole("region", { name: "Task result" }),
      ).toContainText("Report ready");
      await click("Close dialog");
    }
    // Check each sibling after the previous one stopped. The SQL row
    // must still be readable after every code service has finished.
    for (const [name, url] of serving) {
      expect(await (await page.request.get(url)).text()).toBe(
        "Store at aaaaaaaa",
      );
      await release(name).click();
      await click("Stop service");
      await expect(dialog.getByRole("status")).toHaveText("Service stopped");
      await click("Close dialog");
      expect((await page.request.get(url)).status()).toBe(503);
    }

    if (selected.includes("Database")) {
      await hardware("Database").click();
      const reader = await host.postgres!.client("private", password);
      try {
        expect((await reader.query("SELECT id FROM orders")).rows).toEqual([
          { id: 73 },
        ]);
      } finally {
        await reader.end();
      }
      await click("Stop database");
      await expect(dialog.getByText(/Database stopped/)).toBeVisible();
      await click("Close dialog");
      expect(await host.postgres!.denied("private", password)).toBe(true);
    }
    expect(host.workload.vms.size).toBe(0);
  });
}
