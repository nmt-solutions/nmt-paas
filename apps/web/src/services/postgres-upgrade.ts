import "server-only";
import type { Client } from "pg";

// Physical recovery discards unlogged contents. Check before interrupting
// the owner, then check again under the fence in case of concurrent DDL.
export async function hasUnloggedData(client: Client) {
  const result = await client.query(
    "SELECT 1 FROM pg_class WHERE relpersistence='u' LIMIT 1",
  );
  return result.rowCount !== 0;
}

// The gateway refuses new sessions during capture. Enforce the same cut
// in PostgreSQL so an already authorized or pooled client cannot race
// pg_basebackup. Superuser monitoring and replication stay available.
export async function fenceUpgrade(client: Client, submissionId: string) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL lock_timeout = '3s'");
    await client.query(
      "ALTER TABLE nmt_control.identity ADD COLUMN IF NOT EXISTS upgrade_id uuid",
    );
    const marker = await client.query(
      `UPDATE nmt_control.identity SET upgrade_id=$1 WHERE upgrade_id IS NULL
        AND (SELECT datconnlimit FROM pg_database WHERE datname='postgres')=-1`,
      [submissionId],
    );
    if (marker.rowCount !== 1) throw new Error("Database already fenced");
    await client.query("ALTER DATABASE postgres CONNECTION LIMIT 0");
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }

  await client.query(`SELECT pg_terminate_backend(pid, 5000)
    FROM pg_stat_activity WHERE usename='nmt_consumer'`);
  await verifyUpgradeFence(client, submissionId);
}

export async function verifyUpgradeFence(client: Client, submissionId: string) {
  const result = await client.query(
    `SELECT 1 FROM nmt_control.identity WHERE upgrade_id=$1
      AND (SELECT datconnlimit FROM pg_database WHERE datname='postgres')=0
      AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE usename='nmt_consumer')
      AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
      AND NOT EXISTS (SELECT FROM pg_class WHERE relpersistence='u')`,
    [submissionId],
  );
  if (result.rowCount !== 1) throw new Error("Upgrade fence unavailable");
}

// Reopen only the broker's own fence. The storage guard independently
// controls CONNECT and the gateway still needs current signed readiness.
export async function releaseUpgradeFence(
  client: Client,
  submissionId?: string,
) {
  const fence = await client.query(
    `SELECT to_jsonb(i)->>'upgrade_id' AS id FROM nmt_control.identity i`,
  );
  const id = fence.rows[0]?.id;
  if (!id) return;
  if (submissionId && submissionId !== id) throw new Error("Stale upgrade");
  await client.query("BEGIN");
  try {
    const cleared = await client.query(
      `UPDATE nmt_control.identity SET upgrade_id=NULL WHERE upgrade_id=$1
        AND (SELECT datconnlimit FROM pg_database WHERE datname='postgres')=0`,
      [id],
    );
    if (cleared.rowCount !== 1) throw new Error("Changed database fence");
    await client.query("ALTER DATABASE postgres CONNECTION LIMIT -1");
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
