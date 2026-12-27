import { expect } from "@playwright/test";
import { seed } from "../console/capacity-fixture";
import { openConsole, test } from "../console/fixture";

test.use({
  integrations: "firstCustomer",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test("a new owner brings a production project online with one shared allowance", async ({
  page,
  browser,
  request,
  consoleApp: { db, host, origin, tasks, payments },
}) => {
  test.setTimeout(240_000);
  const owner = "user_first_customer";
  host.identity.id = owner;
  // Only the two explicit browser fixtures below may answer HTTPS requests.
  await page.route("https://**/*", (route) => route.abort());
  // Move beyond the explicit project IDs in the disposable inventory.
  await db.exec(
    `SELECT setval(pg_get_serial_sequence('"Projects"', 'id'), 30000)`,
  );
  const account = page.getByRole("link", { name: "Account", exact: true });
  const project = page.getByRole("region", { name: "Orchard" });
  const dialog = page.getByRole("dialog");
  const action = (name: string) =>
    project.getByRole("button", { name, exact: true }).click();
  const click = (name: string) =>
    dialog
      .getByRole("button", { name, exact: true })
      .click({ timeout: 15_000 });

  await test.step("Start on Free and choose each production service", async () => {
    await openConsole(page, origin);
    await expect(
      page.getByRole("heading", { name: "No projects yet" }),
    ).toBeVisible({ timeout: 15_000 });
    await account.click();
    await expect(page.getByRole("heading", { name: "Free plan" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText("0 of 200 CU-hours used")).toBeVisible();
    await expect(page.getByText("Shared across all projects")).toBeVisible();
    await page.getByRole("link", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Orchard");
    const services = ["Frontend", "Backend", "Database", "Job service"];
    for (const name of services) {
      await page.getByRole("checkbox", { name, exact: true }).check();
    }
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(project.getByText("Production", { exact: true })).toHaveCount(
      1,
      { timeout: 15_000 },
    );
    await expect(project.getByText(/preview|staging/i)).toHaveCount(0);
    for (const name of services) {
      await action("Hardware for " + name);
      const size =
        name === "Database"
          ? "0.25 vCPU · 1 GB · 0.25 CU"
          : "0.5 vCPU · 256 MB · 0.5 CU";
      await dialog.getByLabel("CPU and memory").selectOption({ label: size });
      await click("Save hardware");
      await expect(dialog).toBeHidden();
    }
  });

  await test.step("See the outstanding database request after reload", async () => {
    await action("Hardware for Database");
    await click("Request start");
    await expect(dialog.getByRole("status")).toContainText(
      "Waiting for capacity",
    );
    const deadline = await dialog.locator("time").getAttribute("datetime");
    await page.reload();
    await expect(
      project.getByRole("group", { name: "Database", exact: true }),
    ).toContainText("Waiting for capacity");
    await action("Hardware for Database");
    await expect(dialog.locator("time")).toHaveAttribute("datetime", deadline!);
    await expect(dialog).toContainText("No additional capacity planned");
    expect(host.workload.vms.size).toBe(0);
  });

  const refresh = await seed(db, host, 12_000);
  host.identity.id = owner;
  await refresh();
  const postgres = host.postgres!;
  let password = "";
  await test.step("Provision private PostgreSQL when capacity arrives", async () => {
    await expect(dialog.getByRole("status")).toContainText(
      "Hardware reserved",
      { timeout: 20_000 },
    );
    await click("Provision PostgreSQL");
    await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible({
      timeout: 30_000,
    });
    await click("Show password");
    password = await dialog.getByLabel("Consumer password").inputValue();
    await click("Hide password");
    await click("Close dialog");
    const writer = await postgres.client("private", password);
    try {
      await writer.query(
        "CREATE TABLE orders (id integer PRIMARY KEY, crates integer NOT NULL)",
      );
      await writer.query("INSERT INTO orders VALUES (75, 6)");
    } finally {
      await writer.end();
    }
    expect(await postgres.denied("external", password)).toBe(true);
  });

  await test.step("Report a missing database status and recover on reload", async () => {
    const statusRoute = "**/api/trpc/*startStatus*";
    await page.route(statusRoute, (route) => route.abort());
    await page.reload();
    await expect(
      project.getByRole("group", { name: "Database", exact: true }),
    ).toContainText("Status unavailable");
    await page.unroute(statusRoute);
    await page.reload();
    await expect(project.getByText("PostgreSQL 18.6 running")).toBeVisible();
  });

  const inventory = await page.request.get(origin + "/api/trpc/project.list");
  const [orchard] = (await inventory.json()).result.data.json;
  const serviceId = (kind: string): string => {
    const match = orchard.services.find(
      (service: { kind: string }) => service.kind === kind,
    );
    if (!match) throw new Error(`Missing ${kind} in project inventory`);
    return match.id;
  };
  const backend = host.releases.url + "?service=" + serviceId("backend");
  const frontend = host.releases.url + "?service=" + serviceId("frontend");

  async function readOrder() {
    const client = await postgres.client("private", password);
    try {
      const result = await client.query("SELECT id, crates FROM orders");
      expect(result.rows).toHaveLength(1);
      return result.rows[0];
    } finally {
      await client.end();
    }
  }

  host.releases.orderBackend = {
    serviceId: serviceId("backend"),
    read: readOrder,
  };
  host.releases.files = {
    "orders/index": "fixture:orders",
    "shop/index": `<!doctype html>
      <meta charset="utf-8">
      <h1>Dispatch</h1>
      <output></output>
      <script>
        async function showOrder() {
          const response = await fetch("?service=${serviceId("backend")}");
          const output = document.querySelector("output");
          if (!response.ok) {
            output.textContent = "Orders offline";
            return;
          }
          const order = await response.json();
          output.textContent = "Order " + order.id + " · " + order.crates + " crates";
        }
        showOrder();
      </script>`,
    "tasks/greet.ts": `import { task } from "@nmt/jobs";
      export const pack = task({
        id: "pack",
        run(order: { id: number; crates: number }) {
          return "Order " + order.id + " needs " + (order.crates * 2) + " labels";
        }
      });`,
  };

  await test.step("Connect a repository and release two independent roots", async () => {
    await page.route("https://github.com/**", async (route) => {
      const start = new URL(route.request().url());
      const callback = new URL("/connect/github", origin);
      callback.searchParams.set("state", start.searchParams.get("state") ?? "");
      callback.searchParams.set("installation_id", "456");
      callback.searchParams.set("code", "fixture-code");
      await route.fulfill({
        status: 302,
        headers: { location: callback.href },
      });
    });
    for (const [name, root] of [
      ["Backend", "orders"],
      ["Frontend", "shop"],
      ["Job service", "."],
    ] as const) {
      await action("Source for " + name);
      if (name === "Backend") await click("Connect GitHub");
      await dialog
        .getByLabel("GitHub repository")
        .selectOption({ label: "studio/storefront" }, { timeout: 15_000 });
      await dialog.getByLabel("Source root").fill(root);
      await click("Save source");
      await expect(dialog).toBeHidden();
      if (name === "Job service") continue;
      await refresh();
      await action("Release " + name);
      await click("Build and run");
      await expect(dialog.getByRole("status")).toHaveText("Running", {
        timeout: 30_000,
      });
      await click("Close dialog");
    }
    await page.reload();
    await expect(project.getByText("Running", { exact: true })).toHaveCount(2);
    await expect(project.getByText(/Port 3000/)).toBeVisible();
    await expect(project.getByText(/Port 8080/)).toBeVisible();
  });

  // A separate context exercises the released JS without console cookies.
  const shop = await browser.newPage();
  try {
    await shop.goto(frontend);
    await expect(shop.getByText("Order 75 · 6 crates")).toBeVisible();
    const backendExecution = () =>
      [...host.workload.vms.values()].find(
        (guest) => guest.serviceId === serviceId("backend"),
      )?.executionId;
    const originalExecution = backendExecution();
    expect(originalExecution).toBeTruthy();
    const writer = await postgres.client("private", password);
    try {
      await writer.query("UPDATE orders SET crates=9 WHERE id=75");
    } finally {
      await writer.end();
    }
    await shop.reload();
    await expect(shop.getByText("Order 75 · 9 crates")).toBeVisible();
    const order = await (await shop.request.get(backend)).json();
    expect(order).toEqual({ id: 75, crates: 9 });
    expect(backendExecution()).toBe(originalExecution);

    await test.step("Submit the order to a TypeScript task and reopen the result", async () => {
      await refresh();
      await action("Release Job service");
      await click("Publish job image");
      await expect(dialog.getByText(/^Current version 1/)).toBeVisible({
        timeout: 30_000,
      });
      await click("Run pack");
      await dialog.getByLabel("JSON input").fill(JSON.stringify(order));
      await click("Submit run");
      const runs = dialog.getByRole("list", { name: "Recent runs" });
      await expect(runs).toContainText("pack · Queued · Version 1");
      await tasks!.resume();
      await expect(runs).toContainText("pack · Succeeded · Version 1", {
        timeout: 45_000,
      });
      await tasks!.pause();
      await page.reload();
      await expect(
        project.getByText("Version 1", { exact: true }),
      ).toBeVisible();
      await action("Release Job service");
      await runs.getByText("Result", { exact: true }).click();
      await expect(
        runs.getByRole("region", { name: "Task result" }),
      ).toContainText("Order 75 needs 18 labels");
      await click("Close dialog");
    });

    await test.step("Stopping the backend leaves the frontend and order intact", async () => {
      await action("Release Backend");
      await click("Stop service");
      await expect(dialog.getByRole("status")).toHaveText("Service stopped");
      await click("Close dialog");
      expect((await shop.request.get(backend)).status()).toBe(503);
      await shop.reload();
      await expect(shop.getByText("Orders offline")).toBeVisible();
      expect(await readOrder()).toEqual({ id: 75, crates: 9 });
    });
  } finally {
    await shop.close();
  }

  await test.step("Check shared usage after releasing all active compute", async () => {
    await action("Release Frontend");
    await click("Stop service");
    await expect(dialog.getByRole("status")).toHaveText("Service stopped");
    await click("Close dialog");
    expect((await page.request.get(frontend)).status()).toBe(503);
    await action("Hardware for Database");
    await click("Stop database");
    await expect(dialog.getByText(/Database stopped/)).toBeVisible();
    await click("Close dialog");
    expect(await postgres.denied("private", password)).toBe(true);
    expect(host.workload.vms.size).toBe(0);
    await account.click();
    await expect(
      page.getByRole("region", { name: "Shared limits" }),
    ).toContainText("0 of 4 CU active");
    const usage = page.getByRole("region", { name: "Usage by project" });
    await usage.getByText("Orchard", { exact: true }).click();
    for (const resource of [
      "Frontend · Build",
      "Frontend · Frontend",
      "Backend · Build",
      "Backend · Backend",
      "Database · Database",
      "Job service · Build",
      "Job service · Task",
    ]) {
      await expect(usage.getByText(resource, { exact: true })).toBeVisible();
    }
  });

  await test.step("Review one extension for the whole account", async () => {
    await page.route("https://checkout.razorpay.com/**", (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: "window.Razorpay = class {open(){}}",
      }),
    );
    await page.getByText("Billing", { exact: true }).click();
    await expect(page.getByLabel("Quote for")).toBeEnabled();
    await page.getByLabel("Quote for").selectOption({ label: "100 CU-hours" });
    await page.getByRole("button", { name: "Review quote" }).click();
    await expect(
      page.getByRole("region", { name: "100 CU-hour quote" }),
    ).toContainText("₹150.00 once");
    await page.getByRole("button", { name: "Checkout" }).click();
    await expect(page.getByText("Awaiting payment")).toBeVisible();
    await expect(page.getByText("Purchased compute")).toHaveCount(0);
    const order = payments!.orders.at(-1)!;
    expect(order).toMatchObject({ amount: 15_000, currency: "INR" });
    const capture = payments!.event(payments!.capture(order));
    const webhook = origin + "/api/payments/webhook";
    expect((await request.post(webhook, capture)).status()).toBe(202);
    await expect(page.getByText("Payment confirmed")).toBeVisible({
      timeout: 20_000,
    });
    expect((await request.post(webhook, capture)).status()).toBe(202);
    await page.reload();
    await page.getByText("Purchased compute").click();
    const extensions = page.getByRole("list", { name: "Compute extensions" });
    await expect(extensions.getByRole("listitem")).toHaveCount(1);
    await expect(extensions).toContainText("100 of 100 CU-hours left");
  });

  await test.step("Keep the original grant and usage when creating a second project", async () => {
    const usage = page.getByRole("region", { name: "Usage by project" });
    await usage.getByLabel("Exact units").check();
    const consumed = await usage.locator("summary").innerText();
    await page.getByRole("link", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Nursery");
    await page.getByRole("checkbox", { name: "Frontend" }).check();
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page.getByRole("region", { name: "Nursery" })).toBeVisible();
    await expect(project.getByText("Version 1", { exact: true })).toBeVisible();
    await account.click();
    await usage.getByLabel("Exact units").check();
    await expect(usage.locator("summary")).toHaveText(consumed, {
      useInnerText: true,
    });
    await expect(page.getByText(/of 200 included CU-hours left/)).toBeVisible();
    await expect(
      page.getByText("100 CU-hours left", { exact: true }),
    ).toBeVisible();
  });

  await test.step("Deny another account access to services, releases and purchases", async () => {
    const scope = { projectId: orchard.id, serviceId: serviceId("job") };
    const history = () =>
      page.request.get(origin + "/api/trpc/project.jobHistory", {
        params: { input: JSON.stringify({ json: scope }) },
      });
    expect((await history()).status()).toBe(200);
    await page.context().clearCookies();
    host.identity.id = "user_first_neighbor";
    await openConsole(page, origin);
    await expect(
      page.getByRole("heading", { name: "No projects yet" }),
    ).toBeVisible();
    expect((await history()).status()).toBe(404);
    const statuses = await page.request.get(
      origin + "/api/trpc/project.appStatuses",
    );
    expect((await statuses.json()).result.data.json).toEqual({});
    await account.click();
    await expect(page.getByText("0 of 200 CU-hours used")).toBeVisible();
    await expect(page.getByText("Purchased compute")).toHaveCount(0);
  });

  await test.step("Sign back in and read the original order after restart", async () => {
    await page.context().clearCookies();
    host.identity.id = owner;
    await openConsole(page, origin);
    await page.getByRole("link", { name: "All projects" }).click();
    await expect(project.getByText("Stopped manually")).toBeVisible();
    await refresh();
    await action("Hardware for Database");
    await click("Request start");
    await click("Start database");
    await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible({
      timeout: 30_000,
    });
    expect(await readOrder()).toEqual({ id: 75, crates: 9 });
    await click("Stop database");
    await expect(dialog.getByText(/Database stopped/)).toBeVisible();
    expect(await postgres.denied("private", password)).toBe(true);
    expect(host.workload.vms.size).toBe(0);
  });
});
