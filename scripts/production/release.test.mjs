import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync, createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { PGlite } from "@electric-sql/pglite";
import {
  apply,
  migrationClientOptions,
  migrations,
  pending,
  verifyTarget,
} from "./database.mjs";
import { requireApproval } from "./approval.mjs";
import {
  checkConsoleDomain,
  checkLogin,
  matchesHealth,
  stageWeb,
  deployWeb,
  rollout,
  production,
} from "./web.mjs";
import { checkGitHubApp } from "./github-app.mjs";
import {
  artifacts,
  installAndDeploy,
  runtimeFiles,
  runtimePins,
} from "./host.mjs";
import {
  packWorker,
  packSourceBroker,
  packBridgeCheck,
} from "./pack-worker.mjs";
import { connectionProfile, consoleProfile } from "./runner.mjs";
import { startReleaseReport } from "./step.mjs";
import {
  clusterIdentitySql,
  storageIdentity,
} from "../../packages/database/src/access-layer/cluster-identity.ts";

const revision = "a".repeat(40);

test("an enrolled console profile has no host authority", () => {
  const database = {
    name: "nmt_production",
    cluster: "neon-" + "a".repeat(32) + "-" + "b".repeat(32),
    epoch: "fedec5ad-bb0c-4d98-8ed8-22c1060980bb",
  };
  const raw = JSON.stringify({
    database,
    privateKeyFile: "ignored",
    hostname: "ignored",
  });
  const profile = consoleProfile(raw, "private", "tools");
  assert.deepEqual(Object.keys(profile), ["database", "vercelCli"]);
  assert.deepEqual(profile.database, {
    ...database,
    urlFile: join("private", "migration-url"),
  });
  assert.throws(() => connectionProfile(raw, "private", "tools"), /pins/);
  for (const key of Object.keys(database)) {
    const missing = { ...database, [key]: undefined };
    assert.throws(
      () =>
        consoleProfile(
          JSON.stringify({ database: missing }),
          "private",
          "tools",
        ),
      /pins/,
    );
  }
});

test("the hosted runner uses a private SSH listener and fixed credential paths", () => {
  const profile = {
    hostname: "release-ssh.nmtsolutions.in",
    username: "nmt-release",
    hostKey: "k".repeat(43),
    uuid: "18590bd1-4726-4b08-817b-1065007b5d31",
    runtimeDigest: "1".repeat(64),
    database: {
      name: "nmt_production",
      cluster: "nmt-management",
      epoch: "fedec5ad-bb0c-4d98-8ed8-22c1060980bb",
    },
  };
  const load = (overrides) =>
    connectionProfile(
      JSON.stringify({ ...profile, ...overrides }),
      "private",
      "tools",
    );
  const { hostname, target } = load({
    host: "pc.local",
    port: 22,
    privateKeyFile: "other",
    runtime: "other",
    sudoFile: "other",
    vercelCli: "other",
    database: { ...profile.database, urlFile: "other" },
  });
  assert.equal(hostname, profile.hostname);
  assert.equal(target.host, "127.0.0.1");
  assert.equal(target.port, 22222);
  assert.equal(target.username, "nmt-release");
  const neonCluster = "neon-" + "a".repeat(32) + "-" + "b".repeat(32);
  const neon = load({
    database: { ...profile.database, cluster: neonCluster },
  });
  assert.equal(neon.target.database.cluster, neonCluster);
  assert.equal(target.runtime, undefined);
  assert.equal(target.sudoFile, undefined);
  assert.equal(target.privateKeyFile, join("private", "release-key"));
  assert.equal(target.database.urlFile, join("private", "migration-url"));
  assert.equal(
    target.vercelCli,
    join("tools", "nmt-cli/node_modules/vercel/dist/vc.js"),
  );
  for (const override of [
    { hostname: "deploy.nmtsolutions.in" },
    { hostname: "other.nmtsolutions.in" },
    { hostname: "app1.nmtsolutions.in" },
    { hostname: "release-ssh.nmtsolutions.in.example.org" },
    { hostname: ["release-ssh.nmtsolutions.in"] },
    { username: "maryam" },
    { hostKey: "" },
    { uuid: "-".repeat(36) },
    { runtimeDigest: "unapproved" },
    { database: { ...profile.database, epoch: "missing" } },
    { database: { ...profile.database, name: "db?options=unsafe" } },
  ]) {
    assert.throws(() => load(override), /pins/);
  }
  assert.throws(
    () => connectionProfile("invalid"),
    /protected release connection/,
  );
});

test("an unavailable workload tunnel stops the release before migrations", async () => {
  const events = [];
  const record = (event) => events.push(event);
  const expect = async (marker) => {
    if (marker === "READY") throw Error("workload tunnel unavailable");
    record(marker);
  };
  await assert.rejects(
    installAndDeploy({ migrate: () => record("migration") }, expect, record),
    /workload tunnel unavailable/,
  );
  assert.deepEqual(events, ["REVIEWED", "CHECK_TUNNEL"]);
});

test("a migration conflict prevents every configuration, activation and promotion step", async () => {
  for (const conflict of [true, false]) {
    const events = [];
    const deployment = {
      async migrate() {
        events.push("migration");
        if (conflict) throw Error("migration conflict");
      },
      async rollout(activate) {
        events.push("web staging");
        await activate();
        events.push("promote");
      },
    };
    const record = (event) => events.push(event);
    const run = installAndDeploy(deployment, record, record);
    if (conflict) {
      await assert.rejects(run, /migration conflict/);
      assert.deepEqual(events, [
        "REVIEWED",
        "CHECK_TUNNEL",
        "READY",
        "migration",
      ]);
    } else {
      await run;
      assert.deepEqual(events, [
        "REVIEWED",
        "CHECK_TUNNEL",
        "READY",
        "migration",
        "INSTALL",
        "STAGED",
        "web staging",
        "ACTIVATE",
        "HEALTHY",
        "promote",
        "COMMIT",
        "COMMITTED",
      ]);
    }
  }
});

test("protected main approval is bound to the current revision and run", async () => {
  const repository = "nmt-solutions/nmt-paas";
  const env = {
    GH_TOKEN: "test",
    GITHUB_REF: "refs/heads/main",
    GITHUB_REPOSITORY: repository,
    GITHUB_EVENT_NAME: "push",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_RUN_ID: "25",
    GITHUB_ACTOR_ID: "12",
    GITHUB_WORKFLOW_REF:
      repository + "/.github/workflows/production.yml@refs/heads/main",
    GITHUB_SHA: revision,
  };
  const reviewed = {
    state: "approved",
    environments: [{ name: "Production", id: 15716057587 }],
    user: { id: 227400879 },
  };
  const api = (reviews) => async (url) =>
    Response.json(
      url.endsWith("/approvals") ? reviews : { object: { sha: revision } },
    );
  await requireApproval(env, api([reviewed]));
  await requireApproval(
    { ...env, GITHUB_ACTOR_ID: "227400879" },
    api([reviewed]),
  );
  for (const reviews of [
    [],
    [{ ...reviewed, state: "rejected" }],
    [{ ...reviewed, user: { id: 87526354 } }],
    [{ ...reviewed, user: { id: 88206202 } }],
    [{ ...reviewed, environments: [{ name: "Production", id: 1 }] }],
    [{ ...reviewed, environments: [{ name: "preview" }] }],
  ]) {
    await assert.rejects(requireApproval(env, api(reviews)), /review/);
  }
  for (const override of [
    { GITHUB_SHA: "b".repeat(40) },
    { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_EVENT_NAME: "pull_request" },
  ]) {
    await assert.rejects(
      requireApproval({ ...env, ...override }, api([reviewed])),
    );
  }
});

test("Neon migrations use a direct connection with verified TLS", () => {
  const direct =
    "postgresql://migrator@ep-console.region.aws.neon.tech/platform";
  const options = migrationClientOptions(
    direct + "?sslmode=require&channel_binding=require",
    "platform",
  );
  assert.equal(options.connectionString, direct + "?sslmode=verify-full");
  assert.equal(options.enableChannelBinding, true);
  for (const raw of [
    direct.replace("ep-console", "ep-console-pooler"),
    direct.replace("ep-console", "EP-CONSOLE-POOLER"),
    direct.replace("/platform", "/preview"),
    direct + "?host=other",
    direct + "?channel_binding=disable",
    direct + "?options=-csearch_path%3Dnmt_web_preview",
  ]) {
    assert.throws(
      () => migrationClientOptions(raw, "platform"),
      /direct production/,
    );
  }
});

test("Neon identifies a branch separately but keeps the same storage identity", async (t) => {
  const db = await PGlite.create({
    postgresqlconf: "cluster_name = 'nmt-test'",
  });
  t.after(() => db.close());
  // Model only the read-only server settings view. Session variables cannot
  // supply the IDs used to verify a production branch.
  await db.query(
    "CREATE TEMP TABLE settings_fixture(name text, context text, setting text)",
  );
  const identity = clusterIdentitySql.replace(
    "pg_catalog.pg_settings",
    "settings_fixture",
  );
  async function readCluster() {
    const result = await db.query(`SELECT ${identity} AS cluster`);
    return result.rows[0].cluster;
  }
  const tenant = "a".repeat(32);
  const timeline = "b".repeat(32);
  assert.equal(await readCluster(), "nmt-test");
  await db.query(
    "INSERT INTO settings_fixture VALUES ('neon.tenant_id','postmaster',$1)",
    [tenant],
  );
  assert.equal(await readCluster(), null);
  await db.query(
    "INSERT INTO settings_fixture VALUES ('neon.timeline_id','user',$1)",
    [timeline],
  );
  assert.equal(await readCluster(), null);
  await db.query("UPDATE settings_fixture SET context='postmaster'");
  const original = await readCluster();
  assert.equal(original, `neon-${tenant}-${timeline}`);
  await db.query(
    "UPDATE settings_fixture SET setting=$1 WHERE name='neon.timeline_id'",
    ["c".repeat(32)],
  );
  const branch = await readCluster();
  assert.notEqual(branch, original);
  assert.equal(storageIdentity(branch), storageIdentity(original));
  await db.query(
    "UPDATE settings_fixture SET setting=$1 WHERE name='neon.tenant_id'",
    ["d".repeat(32)],
  );
  assert.notEqual(
    storageIdentity(await readCluster()),
    storageIdentity(original),
  );
});

test("migration failure rolls back DDL and its receipt, retry is idempotent", async (t) => {
  const db = await PGlite.create({
    postgresqlconf: "cluster_name = 'nmt-test'",
  });
  t.after(() => db.close());
  const target = {
    name: "postgres",
    cluster: "nmt-test",
    epoch: "e70ec126-dd05-4ff2-a0ed-c9322242111f",
  };
  const changes = migrations();
  await assert.rejects(
    apply(db, target, [{ sql: "SELECT 1; COMMIT;" }]),
    /transaction/,
  );
  const first = await apply(db, target, changes);
  assert.equal(first.initialized, true);
  assert.equal(first.applied, changes.length);
  await assert.rejects(apply(db, target, changes), /enrollment/);
  await db.query('UPDATE "ControlPlane" SET epoch=$1', [target.epoch]);
  await assert.rejects(
    apply(db, { ...target, epoch: undefined }, changes),
    /enrollment/,
  );
  assert.equal((await apply(db, target, changes)).applied, 0);
  const extra = {
    id: "next",
    hash: "one",
    sql: "CREATE TABLE should_rollback (id integer)",
  };
  const conflict = {
    id: "second",
    hash: "two",
    sql: 'CREATE TABLE "ControlPlane" (id integer)',
  };
  await assert.rejects(
    apply(db, target, [...changes, extra, conflict]),
    /already exists/,
  );
  const {
    rows: [result],
  } = await db.query(
    "SELECT to_regclass('should_rollback') AS found, count(*) AS receipts FROM \"_NmtProductionMigrations\"",
  );
  assert.equal(result.found, null);
  assert.equal(Number(result.receipts), changes.length);
  assert.equal((await apply(db, target, [...changes, extra])).applied, 1);
  await assert.rejects(
    apply(db, target, [...changes, { ...extra, hash: "changed" }]),
    /ledger/,
  );
  await assert.rejects(apply(db, target, changes), /ledger/);
  await assert.rejects(
    apply(db, { ...target, cluster: "other" }, changes),
    /dedicated/,
  );
  await db.query("CREATE SCHEMA nmt_web_preview_fixture");
  await assert.rejects(apply(db, target, changes), /dedicated/);
});

test("reject drift, another schema, a shared preview, and a standby", () => {
  const target = { name: "prod", cluster: "primary" };
  const valid = {
    db: "prod",
    cluster: "primary",
    schema: "public",
    primary: true,
    preview: false,
  };
  for (const override of [
    { schema: "other" },
    { primary: false },
    { preview: true },
    { db: "dev" },
  ]) {
    assert.throws(() => verifyTarget({ ...valid, ...override }, target));
  }
  assert.throws(() => pending([{ id: "unrecognized", hash: "wrong" }], []));
});

test("the Vercel launcher can require Next middleware without the local .next package manifest", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "nmt-launcher-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const root = join(folder, "production");
  stageWeb(root, { name: "fixture" }, revision, "console");
  const web = join(root, "apps/web");
  const server = join(web, ".next/server");
  mkdirSync(server, { recursive: true });
  // Vercel loads the generated CommonJS entry under apps/web/package.json.
  writeFileSync(
    join(server, "middleware.js"),
    "module.exports = { handler() {} };",
  );
  writeFileSync(
    join(web, "___next_launcher.cjs"),
    'const { handler } = require("./.next/server/middleware.js"); handler();',
  );
  const result = spawnSync(
    process.execPath,
    ["--no-experimental-require-module", "___next_launcher.cjs"],
    { cwd: web, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
});

test("a direct Vercel production build cannot ship the unstaged console", () => {
  const web = new URL("../../apps/web/", import.meta.url);
  const config = JSON.parse(readFileSync(new URL("vercel.json", web), "utf8"));
  assert.equal(config.git.deploymentEnabled.main, false);

  const result = spawnSync(
    process.execPath,
    [
      "--conditions=react-server",
      "--import",
      "tsx",
      "scripts/check-production.ts",
    ],
    {
      cwd: web,
      env: { ...process.env, VERCEL_ENV: "production" },
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Use the approved production workflow/);
});

test("the ordinary Git preview stays separate from both release exports", (t) => {
  const web = new URL("../../apps/web/", import.meta.url);
  const config = JSON.parse(readFileSync(new URL("vercel.json", web), "utf8"));
  const steps = config.buildCommand.split(" && ");
  assert.equal(steps[0], "node scripts/stage-example.mjs");
  assert.equal(steps[1], "cd ../..");
  assert.equal(
    steps[2],
    "npm run build --workspace @nmt/jobs --workspace @repo/database --workspace @repo/api-sdk --workspace @repo/redis --workspace @repo/queues",
  );
  assert.equal(steps[3], "npm run build --workspace web");
  const cwd = mkdtempSync(join(tmpdir(), "nmt-example-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "src/config"), { recursive: true });
  const script = new URL("scripts/stage-example.mjs", web);
  const stage = (target) =>
    spawnSync(process.execPath, [fileURLToPath(script)], {
      cwd,
      env: {
        ...process.env,
        VERCEL_ENV: target,
        VERCEL_URL: "nmt-preview-fixture.vercel.app",
      },
    }).status;
  assert.equal(stage("production"), 1);
  assert.equal(stage("preview"), 0);
  const read = (name) =>
    JSON.parse(readFileSync(join(cwd, "src/config", name), "utf8"));
  assert.deepEqual(read("activation.json"), {
    workos: false,
    privateImports: false,
    publicWorkloads: false,
  });
  assert.equal(read("artifacts.json").enabled, false);
  assert.equal(read("email.json").sender, null);
  assert.doesNotMatch(
    readFileSync(join(cwd, "src/instrumentation.ts"), "utf8"),
    /services\/recovery/,
  );
  writeFileSync(join(cwd, "private-schema.sql"), "");
  assert.equal(stage("preview"), 1);
});

test("preview reviews every migration in the production history", () => {
  // Check the worktree before export. git ls-files omits new SQL until staged.
  const preview = JSON.parse(
    readFileSync(
      new URL("../private-preview/migration-hashes.json", import.meta.url),
      "utf8",
    ),
  );
  assert.deepEqual(
    Object.keys(preview),
    migrations().map((change) => change.id),
  );
});

function stagePreview(dir) {
  const key = () =>
    generateKeyPairSync("ed25519")
      .publicKey.export({ format: "der", type: "spki" })
      .toString("base64");
  const pairing = join(dir, "pair.json");
  writeFileSync(
    pairing,
    JSON.stringify({
      operatorKey: key(),
      hostKey: key(),
      operatorEmailHash: "1".repeat(64),
    }),
  );
  const preview = join(dir, "preview");
  execFileSync(process.execPath, [
    "scripts/private-preview/stage-web.mjs",
    pairing,
    preview,
  ]);
  return preview;
}

test("the preview schema upgrades in place and rejects drift before DDL", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nmt-upgrade-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const preview = stagePreview(dir);
  const { previewMigrations, migratePreview, schema } =
    await import("../private-preview/preview-migrations.mjs");
  const folder = join(preview, "packages/database/database/development");
  const changes = previewMigrations(folder);
  const baseline = changes.findIndex(
    (m) => m.name === "20261227161142_workload_node_admins",
  );
  assert.ok(baseline > 0);
  const db = await PGlite.create({
    postgresqlconf: "cluster_name = 'preview-test'",
  });
  t.after(() => db.close());
  await db.exec(`CREATE SCHEMA "${schema}";
    SET search_path = "${schema}";
    CREATE TABLE "_NmtPreviewMigrations" (id text PRIMARY KEY, hash text NOT NULL);
    CREATE ROLE nmt_console;`);
  await db.transaction((tx) =>
    migratePreview(tx, changes.slice(0, baseline), true),
  );
  await db.exec("CREATE TABLE keep_data AS SELECT 7 AS value");
  const update = () =>
    db.transaction((tx) => migratePreview(tx, changes, false));
  await db.query('UPDATE "_NmtPreviewMigrations" SET hash=$1 WHERE id=$2', [
    "bad",
    changes[0].name,
  ]);
  await assert.rejects(update, /ledger/);
  await db.query('UPDATE "_NmtPreviewMigrations" SET hash=$1 WHERE id=$2', [
    changes[0].hash,
    changes[0].name,
  ]);
  await db.exec('UPDATE "ControlPlane" SET epoch=gen_random_uuid()');
  await assert.rejects(update, /binding/);
  await db.exec('UPDATE "ControlPlane" SET epoch=NULL');
  const conflict = {
    name: "next",
    hash: "conflict",
    sql: ["CREATE TABLE keep_data(id int)"],
  };
  await assert.rejects(
    db.transaction((tx) => migratePreview(tx, [...changes, conflict], false)),
    /already exists/,
  );
  assert.equal(
    (await db.query('SELECT * FROM "_NmtPreviewMigrations"')).rows.length,
    baseline,
  );
  assert.equal(await update(), changes.length - baseline);
  assert.equal(await update(), 0);
  assert.equal(
    (await db.query("SELECT value FROM keep_data")).rows[0].value,
    7,
  );
  const result =
    await db.query(`SELECT to_regclass('public."WorkloadNodeAdmins"') AS outside,
    has_table_privilege('nmt_console','"WorkloadNodeAdmins"','SELECT') AS readable,
    has_table_privilege('nmt_console','"WorkloadNodeAdmins"','INSERT') AS writable`);
  assert.deepEqual(result.rows[0], {
    outside: null,
    readable: true,
    writable: false,
  });
  const file = join(folder, changes[0].name, "migration.sql");
  writeFileSync(file, "SELECT 1;");
  assert.throws(() => previewMigrations(folder), /reviewed/);
});

test("both Vercel exports share the proxy and have distinct settings", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nmt-export-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const preview = stagePreview(dir);
  for (const name of ["migration-hashes.json", "preview-migrations.mjs"]) {
    assert.deepEqual(
      readFileSync(join(preview, "apps/web", name)),
      readFileSync(join("scripts/private-preview", name)),
    );
  }
  const prod = join(dir, "production");
  const probe = stageWeb(
    prod,
    { name: "prod", urlFile: "must-stay-private" },
    revision,
  );
  const read = (base, path) =>
    readFileSync(join(base, "apps/web", path), "utf8");
  for (const base of [preview, prod]) {
    for (const { id, sql } of migrations()) {
      const file = join(
        base,
        "packages/database/database/development",
        id,
        "migration.sql",
      );
      assert.equal(
        readFileSync(file, "utf8").replaceAll("\r\n", "\n"),
        sql,
        id,
      );
    }
    assert.match(read(base, "src/proxy.ts"), /matchesForwardedOrigin/);
    assert.match(
      read(base, "src/instrumentation.ts"),
      /async function register\(\) \{\}/,
    );
    assert.ok(!existsSync(join(base, ".env")));
  }
  assert.equal(
    JSON.parse(read(prod, "src/config/private-host.json")).mode,
    "disabled",
  );
  assert.equal(
    JSON.parse(read(preview, "src/config/private-host.json")).mode,
    "operator",
  );
  const activation = JSON.parse(read(prod, "src/config/activation.json"));
  assert.equal(activation.workos, true);
  assert.equal(activation.privateImports, false);
  const artifacts = JSON.parse(read(prod, "src/config/artifacts.json"));
  const backups = JSON.parse(read(prod, "src/config/postgres-backups.json"));
  assert.ok(artifacts.enabled && artifacts.passed.includes("P10"));
  assert.ok(artifacts.bucket && backups.bucket);
  assert.notEqual(artifacts.bucket, backups.bucket);
  const previewStorage = JSON.parse(read(preview, "src/config/artifacts.json"));
  assert.equal(previewStorage.enabled, false);
  assert.equal(previewStorage.bucket, "");
  const previewMail = JSON.parse(read(preview, "src/config/email.json"));
  assert.equal(previewMail.enabled, false);
  assert.equal(previewMail.signedWebhooks, false);
  assert.equal(previewMail.sender, null);
  assert.equal(previewMail.keyFingerprint, null);
  const notices = JSON.parse(read(prod, "src/config/email.json"));
  assert.equal(notices.sender, "notices@notify.nmtsolutions.in");
  assert.equal(notices.signedWebhooks, true);
  assert.equal(notices.permission, "sending_access");
  assert.doesNotMatch(read(prod, "release.json"), /must-stay-private/);
  assert.ok(!existsSync(join(preview, "apps/web/release.json")));
  assert.equal(
    JSON.parse(read(prod, "vercel.json")).git.deploymentEnabled.main,
    false,
  );
  assert.equal(JSON.parse(read(prod, "release.json")).id, revision);
  assert.match(probe, /^[0-9a-f]{64}$/);
  assert.ok(!read(prod, "release.json").includes(probe));
  assert.equal(
    JSON.parse(read(prod, "release.json")).probeDigest,
    createHash("sha256").update(probe).digest("hex"),
  );
  await verifyReleaseProbe(dir, prod, probe);
  const consoleExport = join(dir, "console");
  const consoleProbe = stageWeb(
    consoleExport,
    { name: "prod" },
    revision,
    "console",
  );
  assert.equal(
    JSON.parse(read(consoleExport, "release.json")).target,
    "console",
  );
  // Exercise both supported modes without changing the checked-in settings.
  const consoleConfig = join(consoleExport, "apps/web/src/config");
  const releases = JSON.parse(read(consoleExport, "src/config/releases.json"));
  for (const enabled of [false, true]) {
    writeFileSync(
      join(consoleConfig, "activation.json"),
      JSON.stringify({ ...activation, publicWorkloads: enabled }),
    );
    writeFileSync(
      join(consoleConfig, "releases.json"),
      JSON.stringify({
        ...releases,
        productionTarget: "console",
        enabled,
        taskExecution: enabled,
      }),
    );
    await verifyReleaseProbe(
      dir,
      consoleExport,
      consoleProbe,
      "console",
      enabled,
    );
  }
  assert.match(read(prod, "web-build.mjs"), /await checkGitHubApp\(/);
  assert.equal(
    read(prod, "github-app.mjs"),
    readFileSync(new URL("./github-app.mjs", import.meta.url), "utf8"),
  );
  assert.ok(!existsSync(join(preview, "apps/web/github-app.mjs")));
  assert.ok(!existsSync(join(prod, "apps/web/private-schema.sql")));
  assert.ok(
    !existsSync(join(prod, "apps/web/src/services/preview-session.ts")),
  );
  await packWorker(join(dir, "worker.cjs"));
  execFileSync(process.execPath, ["--check", join(dir, "worker.cjs")]);
  // Exercise the packaged entry point, not just the JavaScript parser. The
  // worker has no browser session password or GitHub App private key.
  const worker = spawnSync(
    process.execPath,
    [join(dir, "worker.cjs"), "--check-connections"],
    {
      cwd: dir,
      encoding: "utf8",
      timeout: 15000,
      env: {
        DB_ENV: "production",
        DEV_DATABASE_URL: "postgres://fixture@localhost:1/db",
        PROD_DATABASE_URL: "postgres://fixture@localhost:1/db",
        WORKOS_API_KEY: "fixture-only",
        WORKOS_CLIENT_ID: "client_fixture",
      },
    },
  );
  assert.equal(worker.status, 1);
  assert.match(worker.stderr, /Configure the private artifact connection/);
  assert.doesNotMatch(
    worker.stderr,
    /Invalid environment variables|numbered app zone|fixture-only/,
  );
  await packSourceBroker(join(dir, "broker.cjs"));
  execFileSync(process.execPath, ["--check", join(dir, "broker.cjs")]);
  await packBridgeCheck(join(dir, "check-bridge.cjs"));
  execFileSync(process.execPath, ["--check", join(dir, "check-bridge.cjs")]);
  assert.ok(!existsSync(join(prod, "apps/web/broker.cjs")));
});

test("a successful worker connection check exits without starting recovery", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nmt-check-worker-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const outfile = join(dir, "worker.cjs");
  await build({
    entryPoints: [fileURLToPath(new URL("./worker.mjs", import.meta.url))],
    bundle: true,
    platform: "node",
    format: "cjs",
    define: { productionDatabase: "{}" },
    outfile,
    plugins: [
      {
        name: "isolated-worker",
        setup(build) {
          build.onLoad({ filter: /production-readiness\.ts$/ }, () => ({
            contents: `
              export const productionWorkerConnectionBlockers = () => [];
              export const productionWorkerBlockers = () => ["Workloads closed."];
            `,
          }));
          build.onLoad({ filter: /connections\.mjs$/ }, () => ({
            contents:
              'export function checkConnections() { console.log("Checked"); }',
          }));
          build.onLoad({ filter: /recovery\.ts$/ }, () => ({
            contents:
              'export function start() { throw Error("Unexpected recovery"); }',
          }));
        },
      },
    ],
  });

  const run = (...args) =>
    spawnSync(process.execPath, [outfile, ...args], {
      cwd: dir,
      env: {},
      encoding: "utf8",
      timeout: 5000,
    });
  const check = run("--check-connections");
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /Checked\r?\nWorker connections verified/);
  const normal = run();
  assert.equal(normal.status, 1);
  assert.match(normal.stderr, /Workloads closed/);
  assert.equal(normal.stdout, "");
  assert.equal(run("--check-connections", "--start").status, 1);
});

async function verifyReleaseProbe(
  dir,
  prod,
  probe,
  scope = "platform",
  publicWorkloads = true,
) {
  // Exercise the actual exported route with disposable database and node stubs.
  const stub = join(dir, "probe-dependencies.mjs");
  writeFileSync(
    stub,
    `
    export const database = { execute: async () => {} };
    export const sql = () => "select 1";
    export let checks = 0;
    let sourceChecks = 0;
    export async function checkSourceBroker() {
      sourceChecks++;
      return sourceChecks !== 2;
    }
    export async function checkWorkloadTunnel() {
      checks++;
      if (checks > 2) throw Error("unreachable");
    }
  `,
  );
  const outfile = join(
    dir,
    "probe-test-" + scope + "-" + publicWorkloads + ".mjs",
  );
  await build({
    entryPoints: [join(prod, "apps/web/src/app/api/health/route.ts")],
    tsconfig: "apps/web/tsconfig.json",
    alias: {
      "@repo/api-sdk/node-preflight": stub,
      "@repo/database/drizzle-orm": stub,
      "@repo/database": stub,
    },
    bundle: true,
    platform: "node",
    format: "esm",
    outfile,
  });
  const { GET } = await import(pathToFileURL(outfile).href);
  const request = (value) =>
    GET(
      new Request("https://console.example/api/health", {
        headers: value ? { "X-NMT-Release-Probe": value } : {},
      }),
    );
  assert.deepEqual(await (await request()).json(), { release: revision });
  assert.equal((await request("wrong")).status, 403);
  const verified = await request(probe);
  assert.equal(verified.status, 200);
  if (scope === "console") {
    const result = await verified.json();
    assert.deepEqual(result, {
      release: revision,
      target: "console",
      publicWorkloads,
    });
    assert.equal(matchesHealth(result, revision, scope, publicWorkloads), true);
    assert.equal(matchesHealth(result, revision, "platform"), false);
    assert.equal(matchesHealth(result, "wrong", scope), false);
    assert.equal(
      matchesHealth(result, revision, scope, !publicWorkloads),
      false,
    );
    assert.equal((await request(probe)).status, 200);
    return;
  }
  assert.deepEqual(await verified.json(), {
    release: revision,
    workloadTunnel: true,
    sourceBroker: true,
  });
  assert.equal((await request(probe)).status, 503);
  assert.equal((await request(probe)).status, 503);
}

test("only preparation uploads the unreviewed provisioner", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "nmt-prepare-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const name of [
    "node-manager",
    "nmt-check",
    "nmt-build",
    "node-manager.test",
    "nmt-build.test",
    "nmt-provisioner",
    "worker.cjs",
  ]) {
    writeFileSync(join(folder, name), name);
  }
  const target = { uuid: "host", runtimeDigest: "a".repeat(64) };
  const candidate = await artifacts(folder, target, "prepare");
  assert.equal(
    candidate.paths["nmt-provisioner"],
    join(folder, "nmt-provisioner"),
  );
  const release = await artifacts(folder, target, "release");
  assert.equal(release.hostRuntime, target.runtimeDigest);
  assert.ok(!Object.hasOwn(release.files, "nmt-provisioner"));
  assert.ok(!Object.hasOwn(release.paths, "nmt-provisioner"));
  assert.notEqual(candidate.version, release.version);
});

test("runtime input inventory is independently pinned", (t) => {
  assert.ok(runtimeFiles.includes("nmt-workload-tunnel.service"));
  assert.ok(!runtimeFiles.includes("nmt-transport"));
  const runtime = mkdtempSync(join(tmpdir(), "nmt-pins-"));
  t.after(() => rmSync(runtime, { recursive: true, force: true }));
  const pins = Object.fromEntries(
    runtimeFiles.map((name) => [name, "1".repeat(64)]),
  );
  const body = JSON.stringify(pins);
  const runtimeDigest = createHash("sha256").update(body).digest("hex");
  writeFileSync(join(runtime, "manifest.json"), body);
  assert.deepEqual(runtimePins({ runtime, runtimeDigest }), pins);
  assert.throws(() => runtimePins({ runtime, runtimeDigest: "0".repeat(64) }));
});

test("the release checks the console DNS record against the pinned Vercel project", async () => {
  const cli = async (args) => {
    assert.deepEqual(args, [
      "api",
      "/v6/domains/deploy.nmtsolutions.in/config?projectIdOrName=prj_IMAGsgCoyf3XhkcMCHBeTDEQSQeW",
      "--raw",
    ]);
    return JSON.stringify({ configuredBy: "CNAME", misconfigured: false });
  };
  await checkConsoleDomain(cli);
  for (const data of [
    {},
    { configuredBy: null, misconfigured: false },
    { configuredBy: "CNAME", misconfigured: true },
  ]) {
    await assert.rejects(
      checkConsoleDomain(async () => JSON.stringify(data)),
      /DNS/,
    );
  }
});

test("the staged web build verifies the App identity and signed Push destination", async () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const env = {
    GITHUB_APP_ID: "123",
    GITHUB_APP_SLUG: "example",
    GITHUB_APP_PRIVATE_KEY: privateKey.replaceAll("\n", "\\n"),
    GITHUB_APP_CLIENT_ID: "fixture-client",
  };
  const app = {
    id: 123,
    slug: "example",
    client_id: "fixture-client",
    permissions: { contents: "read" },
    events: ["push"],
  };
  const hook = {
    url: "https://deploy.nmtsolutions.in/api/github/push",
    content_type: "json",
    insecure_ssl: "0",
    secret: "********",
  };
  const callback = "https://deploy.nmtsolutions.in/api/auth/callback";
  const calls = [];
  function verify(metadata = app, config = hook) {
    return checkGitHubApp(env, callback, async (url, options) => {
      assert.equal(options.redirect, "error");
      assert.equal(options.method, "GET");
      assert.ok(options.headers.Authorization.startsWith("Bearer "));
      calls.push(url);
      return Response.json(
        url === "https://api.github.com/app" ? metadata : config,
      );
    });
  }
  await verify();
  assert.deepEqual(calls, [
    "https://api.github.com/app",
    "https://api.github.com/app/hook/config",
  ]);
  for (const change of [
    { id: 456 },
    { slug: "other-app" },
    { client_id: "other-client" },
    { events: ["pull_request"] },
    { permissions: { contents: "none" } },
  ]) {
    await assert.rejects(verify({ ...app, ...change }), /GitHub App/);
  }
  for (const change of [
    { url: "https://preview.example.com/api/github/push" },
    { url: "https://deploy.nmtsolutions.in/connect/github" },
    { content_type: "form" },
    { insecure_ssl: "1" },
    { active: false },
    { secret: null },
    { secret: "" },
  ]) {
    await assert.rejects(verify(app, { ...hook, ...change }), /webhook/);
  }
  await assert.rejects(
    checkGitHubApp(env, callback, async () =>
      Response.json({ message: "sensitive-provider-details" }, { status: 403 }),
    ),
    /Could not read GitHub App settings at \/app$/,
  );
  await assert.rejects(
    checkGitHubApp(env, callback, async () => {
      throw Error("sensitive-provider-details");
    }),
    (error) => {
      assert.match(error.message, /GitHub App/);
      assert.doesNotMatch(
        error.message,
        /sensitive-provider-details|PRIVATE KEY/,
      );
      return true;
    },
  );
});

test("production resolves the actual domain assignment after promotion", async () => {
  const project = {
    id: "prj_IMAGsgCoyf3XhkcMCHBeTDEQSQeW",
    accountId: "team_KcQIKHFr0SKxNkZqEpi2M1Hh",
    rootDirectory: "apps/web",
    name: "nmt-paas-web",
    targets: { production: { id: "dpl_current", alias: [] } },
  };
  const binding = {
    alias: "deploy.nmtsolutions.in",
    projectId: project.id,
    deploymentId: "dpl_current",
    redirect: null,
  };
  const read = (changes = {}) =>
    production(async ([command, path]) => {
      assert.equal(command, "api");
      if (path === "/v9/projects/" + project.id) return JSON.stringify(project);
      assert.equal(path, "/v4/aliases/deploy.nmtsolutions.in");
      return JSON.stringify({ ...binding, ...changes });
    });
  assert.equal(await read(), "dpl_current");
  // The old deployment can still list the domain after another version takes it.
  project.targets.production.alias.push(binding.alias);
  for (const change of [
    { deploymentId: "dpl_competing" },
    { projectId: "prj_other" },
    { alias: "other.example.org" },
    { deletedAt: 123 },
    { redirect: "https://other.example.org" },
  ]) {
    await assert.rejects(read(change), /console domain/);
  }
});

test("web staging cannot assign domains or accept a preview", async () => {
  const project = {
    id: "prj_IMAGsgCoyf3XhkcMCHBeTDEQSQeW",
    accountId: "team_KcQIKHFr0SKxNkZqEpi2M1Hh",
    rootDirectory: "apps/web",
    name: "nmt-paas-web",
    targets: {
      production: { id: "dpl_existing", alias: ["deploy.nmtsolutions.in"] },
    },
    env: [
      {
        key: "WORKOS_API_KEY",
        target: ["production"],
        value: "redacted-test-value",
      },
    ],
  };
  await assert.rejects(
    production(
      async ([, path]) =>
        JSON.stringify(
          path.startsWith("/v4/aliases/")
            ? {
                alias: "deploy.nmtsolutions.in",
                projectId: project.id,
                deploymentId: "dpl_existing",
              }
            : project,
        ),
      true,
    ),
    (error) => {
      assert.match(error.message, /Missing production connections/);
      assert.match(error.message, /ARTIFACT_ENDPOINT/);
      assert.match(error.message, /ARTIFACT_ACCESS_KEY/);
      assert.match(error.message, /ARTIFACT_SECRET/);
      assert.match(error.message, /RESEND_WEBHOOK_SECRET/);
      assert.doesNotMatch(error.message, /redacted-test-value/);
      return true;
    },
  );
  const cli = async (args) => {
    if (args[0] === "deploy") {
      assert.ok(args.includes("--prod") && args.includes("--skip-domain"));
      return "https://nmt-paas-web-xyz-nmt-solutions.vercel.app";
    }
    return JSON.stringify({ target: "preview", readyState: "READY" });
  };
  await assert.rejects(deployWeb(cli), /not ready/);
});

test("console promotion requires approval, rejects host activation and rolls back a broken login", async () => {
  const steps = [];
  let live = "old";
  const flow = {
    scope: "console",
    previous: "old",
    current: async () => live,
    stage: async () => "new",
    approve: async () => steps.push("approval"),
    promote: async (version) => {
      steps.push("promote");
      live = version;
    },
    check: () => checkLogin(async () => new Response(null, { status: 503 })),
    rollback: async (version) => {
      steps.push("restore");
      live = version;
    },
  };
  await assert.rejects(
    rollout({ ...flow, activate: async () => {} }),
    /cannot activate/,
  );
  await assert.rejects(
    rollout({ ...flow, scope: "platform" }),
    /requires Linux/,
  );
  await assert.rejects(rollout(flow), /sign-in/);
  assert.deepEqual(steps, ["approval", "promote", "restore"]);
  assert.equal(live, "old");
  await checkLogin(async (url, options) => {
    assert.equal(url, "https://deploy.nmtsolutions.in/api/auth/login");
    assert.equal(options.redirect, "manual");
    return new Response(null, {
      status: 307,
      headers: {
        location:
          "https://api.workos.com/user_management/authorize?redirect_uri=https%3A%2F%2Fdeploy.nmtsolutions.in%2Fapi%2Fauth%2Fcallback&code_challenge=test",
        "set-cookie":
          "__Host-nmt-login-fixture=fixture; Secure; HttpOnly; Path=/",
      },
    });
  });
});

test("promotion waits for Linux health and restores only its own failed deployment", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nmt-rollout-"));
  const summary = join(dir, "summary.md");
  t.after(() => {
    startReleaseReport(undefined);
    rmSync(dir, { recursive: true, force: true });
  });
  const lines = t.mock.method(console, "log", () => {});
  const errors = t.mock.method(console, "error", () => {});
  for (const failure of [
    "none",
    "stage",
    "approval",
    "activate",
    "check",
    "concurrent",
  ]) {
    let live = "old";
    const steps = [];
    function step(name) {
      steps.push(name);
      if (name === failure) throw Error(name);
    }
    startReleaseReport(failure === "check" ? summary : undefined);
    const task = rollout({
      previous: "old",
      current: async () => live,
      stage: async () => {
        step("stage");
        return "new";
      },
      approve: async () => step("approval"),
      activate: async () => step("activate"),
      promote: async (id) => {
        step("promote");
        live = id;
      },
      check: async () => {
        if (failure === "concurrent") live = "external";
        step("check");
      },
      rollback: async (id) => {
        step("rollback");
        live = id;
      },
    });
    if (failure === "none") await task;
    else await assert.rejects(task);
    if (failure === "none")
      assert.deepEqual(steps, [
        "stage",
        "approval",
        "activate",
        "promote",
        "check",
      ]);
    if (["stage", "approval", "activate"].includes(failure))
      assert.ok(!steps.includes("promote"));
    assert.equal(steps.includes("rollback"), failure === "check");
    if (failure === "check") {
      const report = readFileSync(summary, "utf8");
      assert.match(
        report,
        /Failed · Check deploy\.nmtsolutions\.in\/api\/health/,
      );
      assert.match(report, /Passed · Restore the previous Vercel deployment/);
      assert.equal(errors.mock.callCount(), 1);
      const messages = lines.mock.calls.map((call) => call.arguments[0]);
      assert.equal(
        messages.filter((line) => line.startsWith("::group::")).length,
        messages.filter((line) => line === "::endgroup::").length,
      );
    }
    assert.equal(
      live,
      failure === "none"
        ? "new"
        : failure === "concurrent"
          ? "external"
          : "old",
    );
  }
});
