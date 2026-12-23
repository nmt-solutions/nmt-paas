import { expect } from "@playwright/test";
import { seed } from "../console/capacity-fixture";
import { openConsole, test } from "../console/fixture";

test.setTimeout(180_000);
test.use({
  integrations: "postgresStorage",
  screenshot: "off",
  trace: "off",
  video: "off",
});

test("the minimum database counts tables, indexes and TOAST once and keeps recovery space separate", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  const refresh = await seed(db, host, 8000);
  await db.exec(
    `SELECT setval(pg_get_serial_sequence('"Projects"', 'id'), 1000)`,
  );
  await openConsole(page, origin);
  await page.getByRole("link", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Orders");
  await page.getByRole("checkbox", { name: "Database" }).check();
  await page.getByRole("checkbox", { name: "Frontend" }).check();
  await page.getByRole("button", { name: "Create project" }).click();
  const project = page.getByRole("region", { name: "Orders" });
  const hardware = project.getByRole("button", {
    name: "Hardware for Database",
  });
  const sibling = project.getByRole("button", {
    name: "Hardware for Frontend",
  });
  const dialog = page.getByRole("dialog");
  const click = (name: string) =>
    dialog.getByRole("button", { name, exact: true }).click({ timeout: 15000 });
  await hardware.click();
  await click("Save hardware");
  await hardware.click();
  await expect(dialog.getByText(/Saved size/)).toContainText(
    "0.25 vCPU · 1 GB · 0.25 CU · 1 GB data",
  );
  await click("Request start");
  await click("Provision PostgreSQL");
  await click("Show password");
  const secret = await dialog.getByLabel("Consumer password").inputValue();
  await click("Hide password");
  const postgres = host.postgres!;
  const guest = [...host.workload.vms.values()].find((item) => item.postgres)!;
  expect(guest).toMatchObject({
    cpuMillicores: 250,
    memoryBytes: 1_000_000_000,
    storageBytes: 1_000_000_000,
    postgres: { protectedBytes: 2_147_483_648 },
  });
  const sql = await postgres.client("private", secret);
  expect(
    (
      await sql.query(`SELECT current_setting('temp_file_limit') AS temp,
      current_setting('min_wal_size') AS minimum, current_setting('max_wal_size') AS target,
      current_setting('fsync') AS fsync, current_setting('full_page_writes') AS pages,
      current_setting('synchronous_commit') AS sync, current_setting('wal_level') AS wal`)
    ).rows[0],
  ).toEqual({
    temp: "64MB",
    minimum: "80MB",
    target: "256MB",
    fsync: "on",
    pages: "on",
    sync: "on",
    wal: "replica",
  });
  await expect(
    sql.query(`
    SELECT count(*) FROM (
      SELECT repeat(md5(i::text), 10) AS value FROM generate_series(1,260000) i
      ORDER BY value
    ) sorted`),
  ).rejects.toMatchObject({ code: "53400" });
  await sql.query(
    "CREATE TABLE orders(id integer PRIMARY KEY, receipt text) TABLESPACE pg_default",
  );
  await sql.query(
    "ALTER TABLE orders ALTER COLUMN receipt SET STORAGE EXTERNAL",
  );
  await sql.query("INSERT INTO orders VALUES (66, repeat('x', 40000))");
  await expect(
    sql.query("ALTER TABLE orders DISABLE TRIGGER USER"),
  ).rejects.toMatchObject({ code: "42501" });
  await expect(
    sql.query("SELECT lo_from_bytea(0, 'x'::bytea)"),
  ).rejects.toMatchObject({ code: "42501" });
  const {
    rows: [usage],
  } = await sql.query(`
    SELECT pg_relation_size('orders')::int AS heap,
      pg_indexes_size('orders')::int AS indexes,
      pg_total_relation_size(reltoastrelid)::int AS toast,
      pg_total_relation_size('orders')::int AS total
    FROM pg_class WHERE oid = 'orders'::regclass`);
  expect(usage.heap).toBeGreaterThan(0);
  expect(usage.indexes).toBeGreaterThan(0);
  expect(usage.toast).toBeGreaterThan(40000);
  await page.reload();
  await hardware.click();
  await expect(dialog.getByText("Data usage", { exact: false })).toBeVisible();
  await dialog.getByText("Data usage", { exact: false }).click();
  await expect(
    dialog.getByText(
      `${usage.total.toLocaleString("en-US")} of 1,000,000,000 bytes`,
    ),
  ).toBeVisible();
  await expect(dialog.getByText(/of 2,147,483,648 bytes/)).toBeVisible();
  // Keep the heap at one row per 8 KiB page. PostgreSQL cannot allocate
  // half a page, so the last accepted page must cover the decimal GB.
  await sql.query(
    "CREATE TABLE fillup(payload text) WITH (autovacuum_enabled=false) TABLESPACE pg_default",
  );
  await sql.query("ALTER TABLE fillup ALTER COLUMN payload SET STORAGE PLAIN");
  const allocated = async () =>
    (
      await sql.query(`
    SELECT (pg_total_relation_size('orders') + pg_total_relation_size('fillup'))::int AS bytes`)
    ).rows[0].bytes;
  async function fill(pages: number) {
    await sql.query(
      `INSERT INTO fillup SELECT repeat('d',6000) FROM generate_series(1,$1)`,
      [pages],
    );
  }
  await postgres.recovery("retain");
  // Commit in 32 MiB batches. A single gigabyte flush can starve the
  // loopback authority store and correctly cause the gateway to disconnect.
  for (let pages = 121900; pages > 0; pages -= 4096) {
    await fill(Math.min(pages, 4096));
  }
  await refresh();
  await click("Close dialog");
  await sibling.click();
  await click("Save hardware");
  await sibling.click();
  await click("Request start");
  await click("Start VM check");
  await expect(dialog.getByRole("status")).toContainText("VM running");
  const frontend = [...host.workload.vms.values()].find(
    (item) => item.workload === "frontend",
  )!;
  expect(frontend.projectId).toBe(guest.projectId);
  await click("Close dialog");
  const remaining = 1_000_000_000 - (await allocated());
  expect(remaining).toBeGreaterThan(0);
  await fill(Math.ceil(remaining / 8192) - 1);
  // A second session cannot spend the last page when the first has
  // allocated it on a relation still invisible to other transactions.
  const peer = await postgres.client("private", secret);
  await peer.query("BEGIN");
  await peer.query(
    "CREATE TABLE last_page TABLESPACE pg_default AS SELECT 1 AS id",
  );
  await expect(fill(1)).rejects.toMatchObject({ code: "53100" });
  await peer.query("ROLLBACK");
  await peer.end();
  await fill(1);
  const full = await allocated();
  expect(full).toBeGreaterThanOrEqual(1_000_000_000);
  expect(full).toBeLessThan(1_000_008_192);
  await expect(fill(1)).rejects.toMatchObject({ code: "53100" });
  expect(await allocated()).toBe(full);
  await expect(
    sql.query("CREATE TABLE spill TABLESPACE pg_default AS SELECT 1 AS id"),
  ).rejects.toMatchObject({ code: "53100" });
  expect((await sql.query("SELECT id FROM orders")).rows).toEqual([{ id: 66 }]);
  await page.reload();
  await sibling.click();
  await expect(dialog.getByRole("status")).toContainText("VM running");
  await click("Close dialog");
  await hardware.click();
  await expect(dialog.getByText(/Data full/)).toBeVisible();
  await sql.query("DROP TABLE fillup");
  await expect(dialog.getByText(/Data full/)).toHaveCount(0);
  await sql.query("INSERT INTO orders VALUES (67, 'ok')");
  await sql.query("BEGIN");
  await sql.query("INSERT INTO orders VALUES (68, 'uncommitted')");
  const endpoint = `${origin}/api/projects/${guest.projectId}/services/${guest.serviceId}/postgres`;
  const scope = {
    environmentId: guest.environmentId,
    requestId: guest.requestId,
    executionId: guest.executionId,
  };
  async function observedReserve() {
    const read = await page.request.post(endpoint, {
      headers: { Origin: origin },
      data: { ...scope, action: "read" },
    });
    expect(read.status()).toBe(200);
    const { storage } = await read.json();
    return storage.usage.protectedBytes as number;
  }

  const warning = await postgres.recovery("warn");
  expect(warning.wal).toBeGreaterThan(268435456);
  expect(warning.rows).toEqual([66, 67]);
  await expect(dialog.getByText(/Recovery space is running low/)).toBeVisible({
    timeout: 10000,
  });
  const low = await observedReserve();
  expect(low).toBeGreaterThanOrEqual(1_503_238_554);
  expect(low).toBeLessThan(1_825_361_101);
  const disconnected = new Promise<void>((resolve) => sql.once("end", resolve));
  const suspended = await postgres.recovery("suspend");
  expect(suspended.rows).toEqual([66, 67]);
  await disconnected;
  await page.reload();
  await hardware.click();
  await expect(dialog.getByText(/Connections paused/)).toBeVisible();
  expect(await postgres.denied("private", secret)).toBe(true);
  const paused = await observedReserve();
  expect(paused).toBeGreaterThanOrEqual(1_825_361_101);
  expect(paused).toBeLessThan(2_147_483_648);
  const stale = await page.request.post(endpoint, {
    headers: { Origin: origin },
    data: { ...scope, action: "read", executionId: frontend.executionId },
  });
  expect(stale.status()).toBe(404);
  expect(await stale.text()).toBe("");
  expect(host.workload.vms.get(frontend.executionId)).toEqual(frontend);
  const recovered = await postgres.recovery("release");
  expect(recovered.rows).toEqual([66, 67]);
  await expect(dialog.getByText(/Connections paused/)).toHaveCount(0, {
    timeout: 10000,
  });
  expect(await observedReserve()).toBeLessThan(1_503_238_554);
  const again = await postgres.client("private", secret);
  expect((await again.query("SELECT id FROM orders ORDER BY id")).rows).toEqual(
    [{ id: 66 }, { id: 67 }],
  );
  await again.end();
  await click("Stop database");
  await expect(dialog.getByText(/Database stopped/)).toBeVisible();
  await click("Close dialog");
  await sibling.click();
  await expect(dialog.getByRole("status")).toContainText("VM running");
  await dialog.getByText("Execution details").click();
  await expect(dialog.getByText(frontend.volumeId)).toBeVisible();
  await click("Stop VM");
  await expect(dialog.getByRole("status")).toContainText("VM stopped");
});
