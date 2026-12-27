import { readFileSync } from "node:fs";
import { readMigrationFiles } from "drizzle-orm/migrator";

export const schema = "nmt_web_preview_7c7376b";

export function previewMigrations(migrationsFolder) {
  const reviewed = JSON.parse(
    readFileSync(new URL("./migration-hashes.json", import.meta.url), "utf8"),
  );
  const names = Object.keys(reviewed);
  const changes = readMigrationFiles({ migrationsFolder });
  if (!changes.length || changes.length !== names.length) {
    throw Error("Incomplete reviewed preview migration history");
  }
  for (const [index, file] of changes.entries()) {
    if (file.name !== names[index] || file.hash !== reviewed[file.name]) {
      throw Error("Unreviewed preview migration " + file.name);
    }
    if (
      file.sql.some((stmt) =>
        /(?:\bpublic|"public")\s*\.|\bsearch_path\b|\b(?:alter|create|drop)\s+(?:database|role|schema|extension)\b|^\s*(?:begin|commit|rollback)\s*;/im.test(
          stmt,
        ),
      )
    ) {
      throw Error("Migration needs manual review");
    }
  }
  return changes;
}

async function verifyBinding(client) {
  const {
    rows: [checked],
  } = await client.query(
    `SELECT current_schema() AS first, cluster=current_setting('cluster_name') AND db=current_database() AND checkpoint IS NULL AND activation IS NOT NULL AND epoch IS NULL AND NOT pg_is_in_recovery() AS bound FROM "ControlPlane" WHERE singleton`,
  );
  if (checked?.first !== schema || !checked.bound) {
    throw Error("Unexpected control binding");
  }
}

async function ledgerLength(client, changes) {
  const { rows } = await client.query(
    'SELECT id,hash FROM "_NmtPreviewMigrations" ORDER BY id',
  );
  for (const [index, row] of rows.entries()) {
    const change = changes[index];
    if (!change || row.id !== change.name || row.hash !== change.hash) {
      throw Error("Unexpected migration ledger");
    }
  }
  return rows.length;
}

// The caller holds the preview advisory lock and runs DDL and receipts in
// one transaction. Only a newly created schema may start with an empty ledger.
export async function migratePreview(client, changes, fresh) {
  if (!fresh) await verifyBinding(client);
  const applied = await ledgerLength(client, changes);
  if (fresh !== (applied === 0)) throw Error("Unexpected migration ledger");
  for (const change of changes.slice(applied)) {
    for (const statement of change.sql) await client.query(statement);
    await client.query('INSERT INTO "_NmtPreviewMigrations" VALUES ($1,$2)', [
      change.name,
      change.hash,
    ]);
  }
  if ((await ledgerLength(client, changes)) !== changes.length) {
    throw Error("Incomplete migration ledger");
  }
  await verifyBinding(client);
  return changes.length - applied;
}
