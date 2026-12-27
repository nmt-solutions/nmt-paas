import pg from "pg";
import {
  clusterIdentitySql,
  storageIdentity,
} from "../../packages/database/src/access-layer/cluster-identity.ts";

// Both processes must observe the same enrolled database and a current
// activation. Never use a development connection to repair a missing one.
export async function checkConnections(target, env) {
  if (
    env.DB_ENV !== "production" ||
    !target.epoch ||
    !target.cluster ||
    !target.name
  )
    throw Error("Missing enrolled production identity.");
  const clusters = new Set();
  async function query(key, sql, params = []) {
    const connectionString = env[key];
    if (!connectionString) throw Error("Missing production connection.");
    const client = new pg.Client({
      connectionString,
      connectionTimeoutMillis: 5000,
      query_timeout: 5000,
    });
    try {
      await client.connect();
      const {
        rows: [row],
      } = await client.query(sql, params);
      if (!row?.cluster || clusters.has(storageIdentity(row.cluster)))
        throw Error("Independent primary required.");
      clusters.add(storageIdentity(row.cluster));
      return row;
    } finally {
      await client.end().catch(() => {});
    }
  }
  const { activation } = await query(
    "PROD_DATABASE_URL",
    'SELECT cluster, activation FROM "ControlPlane" WHERE singleton AND epoch=$1 ' +
      `AND cluster=$2 AND db=$3 AND cluster=${clusterIdentitySql} AND db=current_database() ` +
      "AND current_schema()='public' AND checkpoint IS NULL AND activation IS NOT NULL AND NOT pg_is_in_recovery()",
    [target.epoch, target.cluster, target.name],
  );
  await query(
    "CONTROL_AUTHORITY_DATABASE_URL",
    `SELECT ${clusterIdentitySql} AS cluster FROM "ControlAuthority" ` +
      "WHERE epoch=$1 AND activation=$2 AND phase='active' AND NOT pg_is_in_recovery()",
    [target.epoch, activation],
  );
  await query(
    "SECRET_AUTHORITY_DATABASE_URL",
    `SELECT ${clusterIdentitySql} AS cluster WHERE NOT pg_is_in_recovery() ` +
      "AND has_table_privilege('\"SecretAuthority\"', 'SELECT')",
  );
}
