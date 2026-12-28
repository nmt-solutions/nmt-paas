import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { clusterIdentitySql } from "../../packages/database/src/access-layer/cluster-identity.ts";

const directory = fileURLToPath(
  new URL("../../packages/database/database/development/", import.meta.url),
);
const reviewed = JSON.parse(
  readFileSync(new URL("./migrations.json", import.meta.url)),
);

export function migrationBytes(source, name) {
  const sql = readFileSync(source, "utf8").replaceAll("\r\n", "\n");
  const digest = createHash("sha256").update(sql).digest("hex");
  if (digest !== reviewed[name])
    throw Error("Unreviewed production migration " + name);
  return sql;
}

export function migrations() {
  const names = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (!names.length || names.join("\n") !== Object.keys(reviewed).join("\n"))
    throw Error("Review the production migration list before releasing.");
  return names.map((id) => ({
    id,
    hash: reviewed[id],
    sql: migrationBytes(join(directory, id, "migration.sql"), id),
  }));
}

export function pending(rows, changes) {
  if (
    rows.some(
      ({ id, hash }, i) => changes[i]?.id !== id || changes[i].hash !== hash,
    )
  )
    throw Error(
      "The production migration ledger differs from the reviewed history.",
    );
  return changes.slice(rows.length);
}

// The release owns the transaction. Reject explicit transaction control in
// reviewed SQL as well, before the first statement of a new batch is issued.
export function validateBatch(changes) {
  for (const { sql } of changes) {
    if (
      /(?:^|;)\s*(?:commit|rollback|abort|start\s+transaction|prepare\s+transaction|end\s+transaction)\b/im.test(
        sql,
      )
    )
      throw Error("Migration must use the release transaction.");
  }
}

export function reviewMigrations() {
  const history = migrations();
  validateBatch(history);
  console.log(
    "Reviewed migration history",
    history.length,
    "through",
    history.at(-1).id,
  );
}

export function verifyTarget(row, target) {
  if (
    !target.cluster ||
    !target.name ||
    row?.cluster !== target.cluster ||
    row.db !== target.name ||
    row.schema !== "public" ||
    !row.primary ||
    row.preview
  )
    throw Error(
      "Expected the dedicated production database on its approved leader.",
    );
}

export async function apply(client, target, changes) {
  validateBatch(changes);
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SET LOCAL statement_timeout = '90s'");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('nmt-production-release'))",
    );
    const {
      rows: [row],
    } = await client.query(
      `SELECT ${clusterIdentitySql} AS cluster, current_database() AS db, ` +
        "current_schema() AS schema, NOT pg_is_in_recovery() AS primary, " +
        "EXISTS(SELECT 1 FROM pg_namespace WHERE nspname LIKE 'nmt_web_preview%') AS preview, " +
        "to_regclass('public.\"_NmtProductionMigrations\"') IS NOT NULL AS managed, " +
        "EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace) AS populated",
    );
    verifyTarget(row, target);
    if (!row.managed && row.populated)
      throw Error("Existing database has no production ledger.");
    await client.query("SET LOCAL search_path TO public");
    if (!row.managed) {
      await client.query(
        'CREATE TABLE "_NmtProductionMigrations" (id text PRIMARY KEY, hash text NOT NULL)',
      );
    } else {
      const bound = await client.query(
        `SELECT 1 FROM "ControlPlane" WHERE singleton AND cluster=${clusterIdentitySql} AND db=current_database() AND checkpoint IS NULL AND activation IS NOT NULL AND epoch=$1`,
        [target.epoch],
      );
      if (bound.rowCount !== 1)
        throw Error("The production database needs independent enrollment.");
    }
    const { rows } = await client.query(
      'SELECT id, hash FROM "_NmtProductionMigrations" ORDER BY id',
    );
    const remaining = pending(rows, changes);
    for (const change of remaining) {
      for (const statement of change.sql.split("--> statement-breakpoint")) {
        if (statement.trim()) await client.query(statement);
      }
      await client.query(
        'INSERT INTO "_NmtProductionMigrations" VALUES ($1,$2)',
        [change.id, change.hash],
      );
    }
    if (!row.managed) {
      // The original migration predates Neon. Bind only a fresh installation
      // while still inside the initial transaction, never an existing copy.
      const bound = await client.query(
        `UPDATE "ControlPlane" SET cluster=$1
         WHERE singleton AND epoch IS NULL AND db=current_database()
           AND cluster=current_setting('cluster_name') AND ${clusterIdentitySql}=$1`,
        [target.cluster],
      );
      if (bound.rowCount !== 1)
        throw Error("Invalid initial database identity.");
    }
    await client.query("COMMIT");
    return { applied: remaining.length, initialized: !row.managed };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

export function migrationClientOptions(raw, database) {
  if (!URL.canParse(raw))
    throw Error("Invalid production migration connection.");
  const url = new URL(raw);
  const channelBinding = url.searchParams.getAll("channel_binding");
  if (
    !/^postgres(ql)?:$/.test(url.protocol) ||
    !url.hostname ||
    url.hostname.includes("%") ||
    /^[^.]+-pooler\.(?:[^.]+\.)*neon\.tech\.?$/i.test(url.hostname) ||
    url.pathname !== "/" + database ||
    channelBinding.length > 1 ||
    (channelBinding.length === 1 && channelBinding[0] !== "require") ||
    [...url.searchParams.keys()].some(
      (key) => key !== "sslmode" && key !== "channel_binding",
    )
  )
    throw Error(
      "Use a direct production migration connection without overrides.",
    );
  // Always verify the server certificate and hostname. node-postgres
  // negotiates SCRAM-PLUS via a client option when the server offers it.
  url.search = "?sslmode=verify-full";
  return {
    connectionString: url.href,
    connectionTimeoutMillis: 10000,
    enableChannelBinding: true,
  };
}

export async function migrate(target) {
  const raw = readFileSync(target.urlFile, "utf8").trim();
  const client = new pg.Client(migrationClientOptions(raw, target.name));
  const changes = migrations();
  try {
    await client.connect();
    const result = await apply(client, target, changes);
    console.log("Applied production migrations", result.applied);
    if (result.initialized)
      throw Error(
        "Database initialized. Enroll the control authority before activation.",
      );
  } catch (error) {
    if (
      error.constructor === Error &&
      /^(Expected the dedicated|Existing database|Database initialized|The production)/.test(
        error.message,
      )
    )
      throw error;
    throw Error(
      "Production database check or migration failed. Verify the ledger before retrying.",
    );
  } finally {
    await client.end().catch(() => {});
  }
}
