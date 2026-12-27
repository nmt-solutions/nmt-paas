import pg from "pg";
import {
  migratePreview,
  previewMigrations,
  schema,
} from "./preview-migrations.mjs";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const host = process.env.VERCEL_URL;
const app = JSON.parse(readFileSync("src/config/activation.json", "utf8"));
const note = (...parts) => console.log("NMT readiness", ...parts);

if (
  process.env.VERCEL_ENV !== "preview" ||
  process.env.VERCEL_PROJECT_ID !== "prj_IMAGsgCoyf3XhkcMCHBeTDEQSQeW" ||
  !/^nmt-paas(-web)?-[a-z0-9]+-nmt-solutions\.vercel\.app$/.test(host) ||
  app.workos !== true ||
  app.privateImports !== false ||
  app.publicWorkloads !== false
) {
  throw Error("Unexpected preview target");
}
const configPath = "src/config/private-host.json";
const controller = JSON.parse(readFileSync(configPath, "utf8"));
if (
  controller.mode !== "operator" ||
  !controller.hostKey ||
  !controller.operatorKey ||
  !controller.operatorEmailHash
) {
  throw Error("Private host pairing unavailable");
}
controller.origin = "https://" + host;
writeFileSync(configPath, JSON.stringify(controller));
const callback = "https://" + host + "/api/auth/callback";
process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI = callback;
writeFileSync("src/config/preview-origin.json", JSON.stringify({ callback }));

async function redirects(uri) {
  const response = await fetch(
    "https://api.workos.com/user_management/redirect_uris" +
      (uri ? "" : "?limit=100"),
    {
      method: uri ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + process.env.WORKOS_API_KEY,
        "Content-Type": "application/json",
      },
      body: uri ? JSON.stringify({ uri }) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    },
  );
  note(uri ? "AuthKit add" : "AuthKit list", response.status);
  if (!response.ok) throw Error("AuthKit callback configuration unavailable");
  return response.json();
}

function connection() {
  const raw = new URL(process.env.DEV_DATABASE_URL);
  if (
    !/^postgres(ql)?:$/.test(raw.protocol) ||
    !raw.hostname ||
    !raw.pathname ||
    !raw.username ||
    !raw.password
  ) {
    throw Error("Missing database connection details");
  }
  if (raw.hostname.endsWith(".neon.tech")) {
    raw.hostname = raw.hostname.replace("-pooler.", ".");
  }
  raw.search = "";
  raw.searchParams.set("options", "-c search_path=" + schema);
  raw.searchParams.set("sslmode", "verify-full");
  return raw.href;
}

const migrations = previewMigrations(
  "../../packages/database/database/development",
);

async function prepareDatabase() {
  const client = new pg.Client({
    connectionString: connection(),
    connectionTimeoutMillis: 10000,
    statement_timeout: 30000,
  });
  let phase = "connect";
  try {
    await client.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '4s'");
    phase = "scope";
    const {
      rows: [scope],
    } = await client.query(
      "SELECT current_setting('search_path') AS path, current_schema() AS first, has_database_privilege(current_database(),'CREATE') AS allowed",
    );
    if (
      scope.path !== schema ||
      (scope.first !== null && scope.first !== schema)
    )
      throw Error("Unexpected search path");
    note("isolated path", true, "create allowed", scope.allowed);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [schema]);
    const { rowCount: exists } = await client.query(
      "select 1 from pg_namespace where nspname=$1",
      [schema],
    );
    if (!exists) {
      phase = "create isolated schema";
      await client.query('CREATE SCHEMA "' + schema + '"');
      await client.query('REVOKE ALL ON SCHEMA "' + schema + '" FROM PUBLIC');
      const {
        rows: [path],
      } = await client.query("SELECT current_schema() AS first");
      if (path.first !== schema) throw Error("Wrong schema");
      await client.query(
        'CREATE TABLE "_NmtPreviewMigrations" (id text PRIMARY KEY, hash text NOT NULL)',
      );
    }
    phase = "apply reviewed preview migrations";
    const applied = await migratePreview(client, migrations, !exists);
    phase = "private apps";
    await client.query(readFileSync("private-schema.sql", "utf8"));
    await client.query(
      'SELECT t.name,t.active_id,r.id,r.phase,r.verdict,r.dispatched_at FROM "PreviewTarget" t JOIN "PreviewRelease" r ON r.name=t.name LIMIT 0',
    );
    note("private app queue ready");
    await client.query("COMMIT");
    note("isolated schema", exists ? "reused" : "created", "applied", applied);
  } catch (err) {
    note(
      "database stopped at",
      phase,
      "code",
      String(err.code ?? "validation")
        .replace(/[^A-Z0-9_]/gi, "")
        .slice(0, 45),
    );
    await client.query("ROLLBACK").catch(() => {});
    throw Error("Isolated database unavailable");
  } finally {
    await client.end().catch(() => {});
  }
}
const initial = await redirects();
if (!initial.data.some((r) => r.default))
  throw Error("Missing existing application default");
await prepareDatabase();
function npm(args, cwd) {
  const result = spawnSync("npm", args, {
    cwd,
    stdio: "inherit",
    env: process.env,
  });
  if (result.status !== 0) throw Error("Application build failed");
}
npm(
  [
    "run",
    "build",
    "--workspace",
    "@nmt/jobs",
    "--workspace",
    "@repo/database",
    "--workspace",
    "@repo/api-sdk",
    "--workspace",
    "@repo/redis",
    "--workspace",
    "@repo/queues",
  ],
  "../..",
);
npm(["run", "build"], ".");
if (!initial.data.some((r) => r.uri === callback)) {
  const added = await redirects(callback);
  if (added.uri !== callback || added.default !== false)
    throw Error("Check callback registration");
}
const list = await redirects();
if (
  !list.data.some((r) => r.uri === callback) ||
  initial.data.find((r) => r.default)?.id !==
    list.data.find((r) => r.default)?.id
)
  throw Error("Verify provider default");
note("exact callback registered, original default preserved");
