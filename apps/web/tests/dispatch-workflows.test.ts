import {
  fixtureChallenge,
  signingKey,
  nodeProcessSettings,
  authorize,
} from "../../../tests/node-credentials.mjs";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { createServer as tcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, mock, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { UserInfo } from "@workos-inc/authkit-nextjs";
import { Queue, Worker } from "bullmq";
import { Client } from "pg";

const fixtures = new Client({
  connectionString: process.env.IMPORT_TEST_DATABASE_URL,
});
await fixtures.connect();
const directory = await mkdtemp(join(tmpdir(), "nmt-dispatch-"));
const children: ChildProcess[] = [];
async function freePort() {
  const server = tcpServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}
const redisPort = await freePort();
const apiPort = await freePort();
const connection = {
  host: "127.0.0.1",
  port: redisPort,
  password: randomUUID(),
  maxRetriesPerRequest: null,
};
const queue = new Queue("deployment-queue", { connection });
queue.on("error", () => {});
const received: { deploymentId: number; userId: string }[] = [];
let output = "";
function launch(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd = directory,
  input?: string,
) {
  const child = spawn(command, args, {
    env,
    cwd,
    windowsHide: true,
    stdio: [input ? "pipe" : "ignore", "pipe", "pipe", "ipc"],
  });
  children.push(child);
  child.on("error", (error) => {
    output += error.message;
  });
  if (input) {
    child.stdin?.end(input);
  }
  child.stdout?.on("data", (chunk) => {
    output = (output + chunk).slice(-8000);
  });
  child.stderr?.on("data", (chunk) => {
    output = (output + chunk).slice(-8000);
  });
  return child;
}
async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill();
  await exited;
}
async function until(
  check: () => Promise<unknown>,
  message: string,
  milliseconds = 12_000,
) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(50);
  }
  assert.fail(`${message}\n${output}`);
}
const nativeFetch = globalThis.fetch;
let hostMode: "available" | "unavailable" | "lost" | "rejected" = "available";
let holdResponse = false;
let held: ServerResponse | undefined;
let hostRequests = 0;
const transactions: number[] = [];
const host = createServer(async (request, response) => {
  if (fixtureChallenge(request, response)) return;
  assert.ok(request.headers.authorization?.startsWith("NMT "));
  const { rows } = await fixtures.query<{ count: number }>(
    // A caller awaiting this HTTP response with an open transaction is idle
    // in that transaction. Concurrent dispatchers also run autocommit queries
    // and wait for session locks, both of which have an active xact_start.
    `SELECT count(*)::integer AS count FROM pg_stat_activity
     WHERE application_name = $1 AND pid <> pg_backend_pid()
       AND state LIKE 'idle in transaction%'`,
    [
      new URL(process.env.IMPORT_TEST_DATABASE_URL!).searchParams.get(
        "application_name",
      ),
    ],
  );
  transactions.push(rows[0]!.count);
  if (request.url?.match(/^\/apps\/\d+\/retire$/)) {
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({ status: "success", data: { complete: true } }),
    );
    return;
  }
  hostRequests++;
  if (holdResponse) {
    held = response;
    return;
  }
  if (hostMode === "unavailable" || hostMode === "rejected") {
    const statusCode = hostMode === "unavailable" ? 503 : 409;
    response.writeHead(statusCode, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        status: "error",
        statusCode,
        data: null,
        message: "dispatch-fixture-secret rejected",
      }),
    );
    return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const result = await nativeFetch(
    `http://127.0.0.1:${apiPort}/api/v1/deployments/queue`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: await authorize(
          `http://127.0.0.1:${apiPort}/api/v1/deployments/queue`,
          Buffer.concat(chunks).toString(),
        ),
      },
      body: Buffer.concat(chunks),
    },
  );
  const body = await result.text();
  if (hostMode === "lost" && result.ok) {
    response.destroy();
    return;
  }
  response.writeHead(result.status, { "content-type": "application/json" });
  response.end(body);
});
await new Promise<void>((resolve) => host.listen(0, "127.0.0.1", resolve));
const address = host.address();
assert.ok(address && typeof address !== "string");
Object.assign(process.env, {
  DB_ENV: "development",
  DOTENV_CONFIG_PATH: "__dispatch_no_dotenv__",
  WORKOS_CLIENT_ID: "fixture",
  WORKOS_API_KEY: "fixture-workos-key",
  WORKOS_COOKIE_PASSWORD: "fixture".repeat(8),
  NEXT_PUBLIC_WORKOS_REDIRECT_URI: "http://localhost/callback",
  GITHUB_APP_ID: "123",
  GITHUB_APP_SLUG: "fixture-app",
  GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString(),
  ENV_ENCRYPTION_KEY: "11".repeat(32),
  DEV_DATABASE_URL: process.env.IMPORT_TEST_DATABASE_URL,
  PROD_DATABASE_URL: "postgresql://fixture@127.0.0.1:1/unused",
  BASE_DOMAIN: "fixture.localhost",
  NODE_SIGNING_KEY: signingKey,
  API_BASE_URL: `http://127.0.0.1:${address.port}`,
  API_APP_PORT: String(apiPort),
  REDIS_HOST: "127.0.0.1",
  REDIS_PORT: String(redisPort),
  REDIS_PASSWORD: connection.password,
  NEXT_RUNTIME: "nodejs",
});
const root = new URL("../../../", import.meta.url);

function startRedis() {
  // Redis accepts its configuration on stdin. Keep the disposable password
  // out of process listings on both the initial start and the recovery run.
  return launch(
    process.env.REDIS_SERVER_BIN || "redis-server",
    ["-"],
    process.env,
    directory,
    [
      "bind 127.0.0.1",
      "port " + redisPort,
      "requirepass " + connection.password,
      'save ""',
      "appendonly no",
      "",
    ].join("\n"),
  );
}

const redis = startRedis();
const redisProcesses = new Set([redis]);
await until(
  () => queue.client.then((client) => client.info()).catch(() => false),
  "Redis did not start",
);
launch(
  process.execPath,
  ["--import", "tsx", "apps/api/src/index.ts"],
  {
    ...nodeProcessSettings,
    DOTENV_CONFIG_PATH: "__dispatch_no_dotenv__",
    API_APP_PORT: String(apiPort),
    REDIS_HOST: "127.0.0.1",
    REDIS_PORT: String(redisPort),
    REDIS_PASSWORD: connection.password,
  },
  fileURLToPath(root),
);
await until(
  () =>
    nativeFetch(`http://127.0.0.1:${apiPort}/api/v1/health`)
      .then((response) => response.ok)
      .catch(() => false),
  "Express did not start",
);
mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  assert.equal(url.hostname, "api.github.com");
  let data: unknown;
  if (url.pathname === "/apps/fixture-app")
    data = { id: 123, name: "Fixture", slug: "fixture-app" };
  else if (url.pathname === "/app/installations/456")
    data = {
      id: 456,
      app_id: 123,
      account: { id: 99, login: "fixture-owner" },
      suspended_by: null,
    };
  else if (url.pathname === "/app/installations/456/access_tokens")
    data = {
      token: "fixture-github-token",
      expires_at: "2099-01-01T00:00:00Z",
    };
  else if (url.pathname.endsWith("/commits/main"))
    data = { sha: "a".repeat(40) };
  else if (
    url.pathname === "/installation/repositories" ||
    url.pathname === "/repositories/12345"
  ) {
    const repository = {
      id: 12345,
      name: "repo",
      owner: { id: 99, login: "fixture-owner" },
      default_branch: "main",
    };
    const repositories = [
      repository,
      { ...repository, id: 12346, name: "frontend" },
      { ...repository, id: 12347, name: "backend" },
    ];
    data =
      url.pathname === "/installation/repositories"
        ? { total_count: repositories.length, repositories }
        : repository;
  } else throw new Error(`Unexpected GitHub request ${url.pathname}`);
  const response = Response.json(data);
  Object.defineProperty(response, "url", { value: url.toString() });
  return response;
});
const { appRouter } = await import("../src/trpc/routers/_app");
const userInfos = new Map<string, UserInfo>();
async function owner(id: string) {
  await fixtures.query(
    `INSERT INTO "GithubAppInstallations" ("userId", "createdBy", "installationId", state) VALUES ($1,$1,456,'completed')`,
    [id],
  );
  const userInfo: UserInfo = {
    sessionId: `session_${id}`,
    accessToken: "fixture-authkit-token",
    permissions: [],
    user: {
      object: "user",
      id,
      email: `${id}@fixture.invalid`,
      emailVerified: true,
      firstName: null,
      lastName: null,
      profilePictureUrl: null,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      lastSignInAt: null,
      externalId: null,
      metadata: {},
      locale: null,
    },
  };
  userInfos.set(id, userInfo);
  return appRouter.createCaller({ userInfo });
}
const input = {
  repoId: 12345,
  repo: "repo",
  owner: "fixture-owner",
  branch: "main",
  projectName: "Durable app",
  frameworkConfig: {
    framework: "node",
    rootDirectory: "./",
    installCommand: "npm ci",
    buildCommand: "npm run build",
    startCommand: "npm start",
    outputDirectory: "dist",
    port: 3000,
  },
};

// Advance only the fixture's retry clock. Leave the real dispatcher, leases
// and lifecycle locks in charge of whether the handoff can proceed.
async function makeDue(...deploymentIds: number[]) {
  await fixtures.query(
    'UPDATE "DeploymentDispatches" SET "nextAttemptAt" = now() WHERE "deploymentId" = ANY($1)',
    [deploymentIds],
  );
}

async function startRecovery() {
  const child = launch(
    process.execPath,
    [
      "--import",
      "./tests/server-only.mjs",
      "--import",
      "tsx",
      "tests/dispatch-recovery-process.ts",
    ],
    process.env,
    fileURLToPath(new URL("../", import.meta.url)),
  );
  const ready = once(child, "message");
  await Promise.race([
    ready,
    once(child, "exit").then(() =>
      assert.fail(`Recovery process exited: ${output}`),
    ),
  ]);
  return child;
}
const worker = new Worker(
  "deployment-queue",
  async (job) => {
    received.push(job.data);
  },
  { connection },
);
worker.on("error", () => {});
after(async () => {
  mock.restoreAll();
  for (const child of children.filter((child) => !redisProcesses.has(child)))
    await stop(child);
  await worker?.close(true);
  await queue.close();
  for (const child of redisProcesses) await stop(child);
  await fixtures.end();
  host.closeAllConnections();
  await new Promise<void>((resolve) => host.close(() => resolve()));
  await rm(directory, { recursive: true, force: true });
});

test(
  "a fresh web process automatically delivers a durable admission after the host recovers",
  { timeout: 25_000 },
  async () => {
    const caller = await owner("restart-owner");
    hostMode = "unavailable";
    const accepted = await caller.deployment.deploy({
      ...input,
      submissionId: randomUUID(),
    });
    assert.equal(accepted.outcome, "uncertain");
    hostMode = "available";
    const recoveries = await Promise.all([startRecovery(), startRecovery()]);
    try {
      await until(
        async () =>
          received.some(
            ({ deploymentId }) => deploymentId === accepted.deploymentId,
          ),
        "Saved deployment was not recovered",
      );
      assert.deepEqual(received, [
        { deploymentId: accepted.deploymentId, userId: "restart-owner" },
      ]);
      assert.ok(
        transactions.every((count) => count === 0),
        "No network request may hold a database transaction",
      );
      assert.equal(
        (await caller.app.get({ appId: accepted.appId })).deployments.length,
        1,
      );
    } finally {
      for (const recovery of recoveries) await stop(recovery);
    }
  },
);

test(
  "a restart between admission and handoff dispatches only the latest committed generation",
  { timeout: 30_000 },
  async () => {
    const caller = await owner("commit-owner");
    hostMode = "unavailable";
    const first = await caller.deployment.deploy({
      ...input,
      submissionId: randomUUID(),
    });
    const submissionId = randomUUID();
    const admission = launch(
      process.execPath,
      [
        "--import",
        "tsx",
        "tests/dispatch-admission-process.ts",
        String(first.appId),
        submissionId,
      ],
      process.env,
      fileURLToPath(new URL("../", import.meta.url)),
    );
    await Promise.race([
      once(admission, "message"),
      once(admission, "exit").then(() =>
        assert.fail(`Admission exited: ${output}`),
      ),
    ]);
    await stop(admission);
    const saved = await caller.deployment.submission({ submissionId });
    assert.ok(saved);
    assert.equal(saved.generation, 2);
    assert.equal(saved.attempts, 0);
    assert.equal(saved.dispatchState, "pending");
    // Make the superseded handoff due as well, even on fast machines.
    await makeDue(first.deploymentId);
    hostMode = "available";
    const recovery = await startRecovery();
    try {
      await until(
        async () =>
          (await caller.deployment.submission({ submissionId }))?.outcome ===
          "accepted",
        "Committed generation did not recover",
      );
      await until(
        async () =>
          received.some(
            ({ deploymentId }) => deploymentId === saved.deploymentId,
          ),
        "Replacement job was not received",
      );
      assert.deepEqual(
        received.filter(({ userId }) => userId === "commit-owner"),
        [{ userId: "commit-owner", deploymentId: saved.deploymentId }],
      );
      const earlier = await caller.deployment.submission({
        submissionId: first.submissionId,
      });
      assert.equal(earlier?.outcome, "superseded");
      assert.equal(earlier?.attempts, 1);
    } finally {
      await stop(recovery);
    }
  },
);

test(
  "a lost enqueue acknowledgement and repeated submission deliver one retained job",
  { timeout: 25_000 },
  async () => {
    const caller = await owner("lost-ack-owner");
    const request = { ...input, submissionId: randomUUID() };
    hostMode = "lost";
    const accepted = await caller.deployment.deploy(request);
    assert.equal(accepted.outcome, "uncertain");
    await until(
      async () =>
        received.some(
          ({ deploymentId }) => deploymentId === accepted.deploymentId,
        ),
      "The acknowledged-lost job was not consumed",
    );
    const retries = await Promise.all(
      Array.from({ length: 3 }, () => caller.deployment.deploy(request)),
    );
    assert.ok(
      retries.every(
        ({ deploymentId }) => deploymentId === accepted.deploymentId,
      ),
    );
    hostMode = "available";
    const recovery = await startRecovery();
    try {
      await until(
        async () =>
          (
            await caller.deployment.submission({
              submissionId: request.submissionId,
            })
          )?.outcome === "accepted",
        "Lost acknowledgement was not reconciled",
      );
      assert.equal(
        received.filter(
          ({ deploymentId }) => deploymentId === accepted.deploymentId,
        ).length,
        1,
      );
      assert.equal(
        (await caller.app.get({ appId: accepted.appId })).deployments.length,
        1,
      );
    } finally {
      await stop(recovery);
    }
  },
);

test(
  "a definitive host refusal is visible separately from uncertain dispatch and is not retried automatically",
  // Allow the same fresh-process startup budget as the lost-reply case.
  // The observation still covers a full recovery interval after readiness.
  { timeout: 25_000 },
  async () => {
    const caller = await owner("rejected-owner");
    hostMode = "rejected";
    const submissionId = randomUUID();
    const result = await caller.deployment.deploy({ ...input, submissionId });
    assert.equal(result.outcome, "rejected");
    assert.equal(result.dispatchState, "rejected");
    assert.ok(!JSON.stringify(result).includes("dispatch-fixture-secret"));
    const before = hostRequests;
    const recovery = await startRecovery();
    try {
      await delay(5_500);
      assert.equal(hostRequests, before);
      const found = await caller.deployment.submission({ submissionId });
      assert.equal(found?.outcome, "rejected");
      const statuses = await caller.deployment.dispatches({
        appId: result.appId,
      });
      assert.equal(statuses[0]?.state, "rejected");
      assert.equal(
        received.filter(
          ({ deploymentId }) => deploymentId === result.deploymentId,
        ).length,
        0,
      );
    } finally {
      hostMode = "available";
      await stop(recovery);
    }
  },
);

test(
  "a failed dispatch confirmation survives process restart and lease expiry without another job",
  { timeout: 50_000 },
  async () => {
    const caller = await owner("confirmation-owner");
    const submissionId = randomUUID();
    hostMode = "available";
    await fixtures.query(
      `CREATE FUNCTION reject_dispatch_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.state = 'dispatched' THEN RAISE EXCEPTION 'dispatch-fixture-secret confirmation failure'; END IF; RETURN NEW; END $$`,
    );
    await fixtures.query(
      `CREATE TRIGGER reject_dispatch_confirmation BEFORE UPDATE ON "DeploymentDispatches" FOR EACH ROW EXECUTE FUNCTION reject_dispatch_confirmation()`,
    );
    let result;
    try {
      result = await caller.deployment.deploy({ ...input, submissionId });
      assert.equal(result.outcome, "uncertain");
      await until(
        async () =>
          received.some(
            ({ deploymentId }) => deploymentId === result!.deploymentId,
          ),
        "Job was not consumed before persistence failure",
      );
    } finally {
      await fixtures.query(
        `DROP TRIGGER reject_dispatch_confirmation ON "DeploymentDispatches"; DROP FUNCTION reject_dispatch_confirmation()`,
      );
    }
    const recovery = await startRecovery();
    await stop(recovery);
    const restarted = await startRecovery();
    try {
      await until(
        async () =>
          (await caller.deployment.submission({ submissionId }))?.outcome ===
          "accepted",
        "Expired lease did not recover after restart",
        38_000,
      );
      assert.equal(
        received.filter(
          ({ deploymentId }) => deploymentId === result!.deploymentId,
        ).length,
        1,
      );
    } finally {
      await stop(restarted);
    }
  },
);

test(
  "a real Redis outage leaves a saved intent that is delivered after Redis returns",
  { timeout: 30_000 },
  async () => {
    const caller = await owner("redis-outage-owner");
    await stop(redis);
    hostMode = "available";
    const submissionId = randomUUID();
    const result = await caller.deployment.deploy({ ...input, submissionId });
    assert.equal(result.outcome, "uncertain");
    const resumedRedis = startRedis();
    redisProcesses.add(resumedRedis);
    await until(
      () => queue.client.then((client) => client.info()).catch(() => false),
      "Redis did not restart",
    );
    const recovery = await startRecovery();
    try {
      await until(
        async () =>
          received.some(
            ({ deploymentId }) => deploymentId === result.deploymentId,
          ),
        "Redis recovery did not deliver the intent",
      );
      assert.equal(
        (await caller.app.get({ appId: result.appId })).deployments.length,
        1,
      );
      assert.equal(
        (await caller.deployment.submission({ submissionId }))?.outcome,
        "accepted",
      );
    } finally {
      await stop(recovery);
      // Leave Redis available for the consumer/queue shutdown in the shared hook.
      assert.equal(resumedRedis.exitCode, null);
    }
  },
);

test(
  "recovery preserves the integrated eligibility rule for pending work",
  { timeout: 40_000 },
  async () => {
    const caller = await owner("retired-pending-owner");
    hostMode = "unavailable";
    const result = await caller.deployment.deploy({
      ...input,
      submissionId: randomUUID(),
    });
    await fixtures.query(
      `UPDATE "Projects" SET "resourceStatus" = 'inactive' WHERE id = $1`,
      [result.projectId],
    );
    hostMode = "available";
    const before = hostRequests;
    const recovery = await startRecovery();
    try {
      await delay(6_000);
      assert.equal(hostRequests, before);
      assert.equal(
        received.filter(
          ({ deploymentId }) => deploymentId === result.deploymentId,
        ).length,
        0,
      );
      assert.equal(
        await caller.deployment.submission({
          submissionId: result.submissionId,
        }),
        null,
      );
    } finally {
      await stop(recovery);
    }

    // Retirement and startup dispatch share the production lifecycle lock.
    // Arrange retirement first while a real session holds the app's turn.
    const appOwner = await owner("app-retired-pending-owner");
    hostMode = "unavailable";
    const pending = await appOwner.deployment.deploy({
      ...input,
      submissionId: randomUUID(),
    });
    assert.equal(pending.outcome, "uncertain");
    await makeDue(pending.deploymentId);
    const blocker = new Client({
      connectionString: process.env.IMPORT_TEST_DATABASE_URL,
    });
    await blocker.connect();
    await blocker.query("SELECT pg_advisory_lock(2121, $1)", [pending.appId]);
    const retirement = appOwner.app.delete({ appId: pending.appId });
    void retirement.catch(() => undefined);
    let startup: ChildProcess | undefined;
    const waiters = async () =>
      Number(
        (
          await fixtures.query(
            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND classid = 2121 AND objid = $1 AND NOT granted",
            [pending.appId],
          )
        ).rows[0].count,
      );
    try {
      await until(
        async () => (await waiters()) === 1,
        "Retirement did not wait",
      );
      hostMode = "available";
      const beforeDispatch = hostRequests;
      startup = await startRecovery();
      await until(
        async () => (await waiters()) === 2,
        "Dispatch recovery did not wait for the existing app lifecycle turn",
      );
      await blocker.query("SELECT pg_advisory_unlock(2121, $1)", [
        pending.appId,
      ]);
      assert.equal((await retirement).resourceStatus, "inactive");
      await until(
        async () => (await waiters()) === 0,
        "Recovery did not finish",
      );
      await delay(250);
      assert.equal(hostRequests, beforeDispatch);
      assert.equal(
        received.filter(
          ({ deploymentId }) => deploymentId === pending.deploymentId,
        ).length,
        0,
      );
      assert.equal(
        await appOwner.deployment.submission({
          submissionId: pending.submissionId,
        }),
        null,
      );
      await assert.rejects(
        appOwner.deployment.dispatches({ appId: pending.appId }),
        { code: "NOT_FOUND" },
      );
      await assert.rejects(
        appOwner.app.redeploy({
          appId: pending.appId,
          submissionId: pending.submissionId,
        }),
        { code: "NOT_FOUND" },
      );
      assert.equal(
        (await appOwner.app.retirementStatus({ appId: pending.appId }))
          .retirement?.status,
        "complete",
      );
      assert.ok(transactions.every((count) => count === 0));
    } finally {
      await blocker.end();
      await retirement;
      if (startup) await stop(startup);
    }

    // A project holds its first child turn while waiting for the second. A
    // fresh dispatcher must wait behind that complete visibility lock set.
    const projectOwner = await owner("project-retired-pending-owner");
    hostMode = "unavailable";
    const requests = [
      { ...input, repoId: 12346, repo: "frontend", submissionId: randomUUID() },
      { ...input, repoId: 12347, repo: "backend", submissionId: randomUUID() },
    ];
    const admissions = [];
    for (const request of requests) {
      const admission = await projectOwner.deployment.deploy(request);
      assert.equal(admission.outcome, "uncertain");
      admissions.push(admission);
    }
    const [first, second] = admissions;
    assert.ok(first && second);
    await fixtures.query(`UPDATE "Apps" SET "projectId" = $1 WHERE id = $2`, [
      first.projectId,
      second.appId,
    ]);
    await makeDue(first.deploymentId, second.deploymentId);
    const projectBlocker = new Client({
      connectionString: process.env.IMPORT_TEST_DATABASE_URL,
    });
    await projectBlocker.connect();
    await projectBlocker.query("SELECT pg_advisory_lock(2121, $1)", [
      second.appId,
    ]);
    const projectRetirement = projectOwner.project.deleteProject({
      projectId: first.projectId,
    });
    void projectRetirement.catch(() => undefined);
    let projectStartup: ChildProcess | undefined;
    const projectWaiters = async (appId: number) =>
      Number(
        (
          await fixtures.query(
            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND classid = 2121 AND objid = $1 AND NOT granted",
            [appId],
          )
        ).rows[0].count,
      );
    try {
      await until(
        async () => (await projectWaiters(second.appId)) === 1,
        "Project retirement did not wait for the second child",
      );
      assert.equal(
        (await projectOwner.app.get({ appId: first.appId })).resourceStatus,
        "active",
      );
      assert.equal(
        (await projectOwner.app.get({ appId: second.appId })).resourceStatus,
        "active",
      );
      hostMode = "available";
      const beforeProjectDispatch = hostRequests;
      projectStartup = await startRecovery();
      await until(
        async () =>
          (await projectWaiters(first.appId)) === 1 &&
          (await projectWaiters(second.appId)) === 2,
        "Dispatch recovery did not wait behind every project child turn",
      );
      for (const admission of admissions) {
        const status = await projectOwner.deployment.submission({
          submissionId: admission.submissionId,
        });
        assert.equal(status?.deploymentId, admission.deploymentId);
        assert.equal(status?.outcome, "uncertain");
        assert.ok(
          status?.nextAttemptAt,
          "Committed dispatch lease stays visible",
        );
      }
      await projectBlocker.query("SELECT pg_advisory_unlock(2121, $1)", [
        second.appId,
      ]);
      assert.equal((await projectRetirement).retirement?.status, "complete");
      await until(
        async () =>
          (await projectWaiters(first.appId)) === 0 &&
          (await projectWaiters(second.appId)) === 0,
        "Project dispatch recovery did not finish",
      );
      assert.equal(hostRequests, beforeProjectDispatch);
      const retainedJobs = await queue.getJobs();
      for (const admission of admissions) {
        assert.equal(
          retainedJobs.some(
            (job) => job.data.deploymentId === admission.deploymentId,
          ),
          false,
        );
        assert.equal(
          received.filter(
            ({ deploymentId }) => deploymentId === admission.deploymentId,
          ).length,
          0,
        );
        assert.equal(
          await projectOwner.deployment.submission({
            submissionId: admission.submissionId,
          }),
          null,
        );
        await assert.rejects(
          projectOwner.deployment.dispatches({ appId: admission.appId }),
          { code: "NOT_FOUND" },
        );
        await assert.rejects(
          projectOwner.app.redeploy({
            appId: admission.appId,
            submissionId: randomUUID(),
          }),
          { code: "NOT_FOUND" },
        );
      }
      for (const request of requests)
        await assert.rejects(projectOwner.deployment.deploy(request), {
          code: "NOT_FOUND",
        });
      assert.equal(
        (
          await projectOwner.project.retirementStatus({
            projectId: first.projectId,
          })
        ).retirement?.status,
        "complete",
      );
      assert.ok(transactions.every((count) => count === 0));
    } finally {
      await projectBlocker.end();
      await projectRetirement;
      if (projectStartup) await stop(projectStartup);
    }
  },
);

test(
  "the owner UI reuses the submission after a lost response and remount",
  { timeout: 25_000 },
  async () => {
    const caller = await owner("ui-owner");
    hostMode = "available";
    const first = await caller.deployment.deploy({
      ...input,
      submissionId: randomUUID(),
    });
    const { exerciseDispatchUI } = await import(
      new URL("./dispatch-ui.mjs", import.meta.url).href
    );
    await exerciseDispatchUI({
      appRouter,
      userInfo: userInfos.get("ui-owner"),
      caller,
      appId: first.appId,
      importInput: input,
      setHostMode: (mode: typeof hostMode) => {
        hostMode = mode;
      },
    });
  },
);

async function waitForAppWaiters(appId: number, count: number) {
  await until(
    async () => {
      const locks = await fixtures.query(
        "SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND classid = 2121 AND objid = $1 AND NOT granted",
        [appId],
      );
      return locks.rows.length === count;
    },
    `Expected ${count} requests waiting for app ${appId}`,
    2_000,
  );
}

test(
  "cancelling a redeploy waiting for the app releases its database wait without a new generation",
  { timeout: 15_000 },
  async () => {
    const userId = "waiting-redeploy-owner";
    const caller = await owner(userId);
    hostMode = "available";
    const first = await caller.deployment.deploy({
      ...input,
      submissionId: randomUUID(),
    });
    const { appId } = first;
    const controller = new AbortController();
    const submitting = appRouter.createCaller(
      { userInfo: userInfos.get(userId)! },
      { signal: controller.signal },
    );
    const submissionId = randomUUID();
    const before = hostRequests;
    // Hold the same turn as an in-flight runtime operation. A disconnected
    // caller must leave the wait queue even while that operation is busy.
    await fixtures.query("SELECT pg_advisory_lock(2121, $1)", [appId]);
    const cancelled = assert.rejects(
      submitting.app.redeploy({ appId, submissionId }),
    );
    try {
      await waitForAppWaiters(appId, 1);
      controller.abort();
      await cancelled;
      await waitForAppWaiters(appId, 0);
    } finally {
      controller.abort();
      await fixtures.query("SELECT pg_advisory_unlock(2121, $1)", [appId]);
      await cancelled;
    }

    assert.equal(await caller.deployment.submission({ submissionId }), null);
    assert.equal(hostRequests, before);
    const retry = await caller.app.redeploy({ appId, submissionId });
    assert.equal(retry.generation, first.generation + 1);
    assert.equal(retry.dispatchState, "dispatched");
  },
);

test(
  "cancelling project retirement while waiting for one app lets its sibling redeploy",
  { timeout: 15_000 },
  async () => {
    const userId = "cancel-project-owner";
    const caller = await owner(userId);
    hostMode = "available";
    const first = await caller.deployment.deploy({
      ...input,
      submissionId: randomUUID(),
    });
    const second = await caller.deployment.deploy({
      ...input,
      repoId: 12347,
      repo: "backend",
      submissionId: randomUUID(),
    });
    await fixtures.query(`UPDATE "Apps" SET "projectId" = $1 WHERE id = $2`, [
      first.projectId,
      second.appId,
    ]);

    const controller = new AbortController();
    const retiring = appRouter.createCaller(
      { userInfo: userInfos.get(userId)! },
      { signal: controller.signal },
    );
    await fixtures.query("SELECT pg_advisory_lock(2121, $1)", [second.appId]);
    const cancelled = assert.rejects(
      retiring.project.deleteProject({ projectId: first.projectId }),
    );
    let sibling: ReturnType<typeof caller.app.redeploy> | undefined;
    try {
      await waitForAppWaiters(second.appId, 1);
      sibling = caller.app.redeploy({
        appId: first.appId,
        submissionId: randomUUID(),
      });
      await waitForAppWaiters(first.appId, 1);
      controller.abort();
      await cancelled;
      await waitForAppWaiters(second.appId, 0);
      await waitForAppWaiters(first.appId, 0);
      assert.equal((await sibling).dispatchState, "dispatched");
      const active = await caller.app.get({ appId: second.appId });
      assert.equal(active.resourceStatus, "active");
    } finally {
      controller.abort();
      await fixtures.query("SELECT pg_advisory_unlock(2121, $1)", [
        second.appId,
      ]);
      await Promise.allSettled([cancelled, sibling]);
    }
  },
);

test(
  "cancelling redeploy during handoff closes the request and preserves its generation for retry",
  { timeout: 25000 },
  async () => {
    const userId = "cancel-dispatch-owner";
    const caller = await owner(userId);
    hostMode = "available";
    const { appId } = await caller.deployment.deploy({
      ...input,
      submissionId: randomUUID(),
    });
    const controller = new AbortController();
    const submitting = appRouter.createCaller(
      { userInfo: userInfos.get(userId)! },
      { signal: controller.signal },
    );
    const submissionId = randomUUID();
    holdResponse = true;
    try {
      const request = submitting.app.redeploy({ appId, submissionId });
      await until(async () => held, "Expected a handoff");
      controller.abort();
      await assert.rejects(request);
      await until(
        async () => held?.destroyed,
        "Handoff connection still open",
        2000,
      );
    } finally {
      holdResponse = false;
      held?.destroy();
    }

    const saved = await caller.deployment.submission({ submissionId });
    assert.equal(saved?.generation, 2);
    assert.equal(saved.dispatchState, "pending");
    await fixtures.query(
      'UPDATE "DeploymentDispatches" SET "leaseUntil" = now(), "nextAttemptAt" = now() WHERE "deploymentId" = $1',
      [saved.deploymentId],
    );
    const replay = await caller.app.redeploy({ appId, submissionId });
    assert.equal(replay.deploymentId, saved.deploymentId);
    assert.equal(replay.generation, 2);
    assert.equal(replay.dispatchState, "dispatched");
    assert.equal((await caller.app.get({ appId })).deployments.length, 2);
  },
);
