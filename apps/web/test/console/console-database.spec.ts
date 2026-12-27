import { expect, test } from "@playwright/test";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { Client } from "pg";
import { ConsoleDatabase } from "./console-database";

test("queued active and retired project reads keep their own parameters", async () => {
  const cleanup = new AsyncDisposableStack();
  try {
    const db = new ConsoleDatabase();
    await db.waitReady;
    cleanup.defer(() => db.close());
    await db.exec(`
      CREATE TABLE projects (id integer, status text);
      INSERT INTO projects VALUES (1, 'active'), (2, 'active');
    `);
    const server = new PGLiteSocketServer({
      db,
      host: "127.0.0.1",
      port: 0,
      maxConnections: 3,
    });
    await server.start();
    cleanup.defer(() => server.stop());

    async function connect() {
      const client = new Client({
        connectionString: `postgresql://postgres@${server.getServerConn()}/postgres`,
      });
      await client.connect();
      cleanup.defer(() => client.end());
      return client;
    }

    const monitor = await connect();
    const retired = await connect();
    const active = await connect();
    await monitor.query("BEGIN");
    // Hold both reads behind a background write, as on a Projects reload.
    const query = "SELECT id FROM projects WHERE status = $1 ORDER BY id";
    const reads = Promise.all([
      retired.query(query, ["retired"]),
      active.query(query, ["active"]),
    ]);
    try {
      await expect.poll(() => server.getStats().queuedQueries).toBe(2);
    } finally {
      await monitor.query("COMMIT");
    }
    const [history, current] = await reads;
    expect(history.rows).toEqual([]);
    expect(current.rows).toEqual([{ id: 1 }, { id: 2 }]);

    await expect(
      active.query("SELECT $1::integer", ["bad"]),
    ).rejects.toMatchObject({
      code: "22P02",
    });
    expect((await retired.query(query, ["active"])).rowCount).toBe(2);
  } finally {
    await cleanup.disposeAsync();
  }
});
