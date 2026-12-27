import {
  fixtureChallenge,
  signingKey,
} from "../../../tests/node-credentials.mjs";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { after, mock, test } from "node:test";
import type { UserInfo } from "@workos-inc/authkit-nextjs";
import { mockSession } from "./fixtures/session";
import { Client } from "pg";
import * as Effect from "effect/Effect";
import {
  consumeRuntimeLogStream,
  encodeRuntimeLogEvent,
  type RuntimeLogEvent,
} from "@repo/api-sdk/runtime-logs";

assert.ok(process.env.AUTH_TEST_DATABASE_URL, "Run npm run test:eligibility");
const hostRequests: string[] = [];
const host = createServer((request, response) => {
  if (fixtureChallenge(request, response)) return;
  assert.ok(request.headers.authorization?.startsWith("NMT "));
  hostRequests.push(`${request.method} ${request.url}`);
  if (request.url?.startsWith("/logs/stream/")) {
    const deploymentId = Number(request.url.split("/").at(-1));
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      [
        encodeRuntimeLogEvent({ type: "runtime", deploymentId }),
        encodeRuntimeLogEvent({ type: "log", text: "fixture runtime output" }),
        encodeRuntimeLogEvent({ type: "end", reason: "eof" }),
      ].join(""),
    );
    return;
  }
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify({ status: "success", data: true }));
});
await new Promise<void>((resolve) => host.listen(0, "127.0.0.1", resolve));
const address = host.address();
assert.ok(address && typeof address !== "string");
Object.assign(process.env, {
  DB_ENV: "development",
  DOTENV_CONFIG_PATH: "__eligibility_test_no_dotenv__",
  WORKOS_CLIENT_ID: "client_fixture",
  WORKOS_API_KEY: "sk_test_fixture",
  WORKOS_COOKIE_PASSWORD: "fixture-cookie-password-at-least-32-characters",
  NEXT_PUBLIC_WORKOS_REDIRECT_URI: "http://localhost:3000/api/auth/callback",
  GITHUB_APP_ID: "123",
  GITHUB_APP_SLUG: "fixture-app",
  GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString(),
  ENV_ENCRYPTION_KEY: "01".repeat(32),
  DEV_DATABASE_URL: process.env.AUTH_TEST_DATABASE_URL,
  PROD_DATABASE_URL: "postgres://fixture:fixture@127.0.0.1:1/unused",
  BASE_DOMAIN: "fixture.localhost",
  NODE_SIGNING_KEY: signingKey,
  API_BASE_URL: `http://127.0.0.1:${address.port}`,
});

let authenticatedUser: string | null = "eligibility-owner";
mockSession(() => authenticatedUser);
const { appRouter } = await import("../src/trpc/routers/_app");
const githubRequests: string[] = [];
let beforeCommitResponse: (() => Promise<void>) | undefined;
const nativeFetch = globalThis.fetch;
mock.method(
  globalThis,
  "fetch",
  async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(
      input instanceof Request ? input.url : input.toString(),
    );
    if (url.hostname === "127.0.0.1") return nativeFetch(input, init);
    assert.equal(
      url.hostname,
      "api.github.com",
      "Only fixture GitHub requests are allowed",
    );
    githubRequests.push(url.pathname);
    const json = (data: unknown, status = 200) => {
      const response = Response.json(data, { status });
      Object.defineProperty(response, "url", { value: url.toString() });
      return response;
    };
    if (url.pathname === "/apps/fixture-app")
      return json({ id: 123, name: "Fixture", slug: "fixture-app" });
    if (url.pathname.endsWith("/access_tokens"))
      return json(
        { token: "ghs_fixture", expires_at: "2099-01-01T00:00:00Z" },
        201,
      );
    if (url.pathname === "/app/installations/456")
      return json({
        id: 456,
        app_id: 123,
        account: { id: 99, login: "fixture-owner" },
        suspended_by: null,
      });
    if (url.pathname.includes("/commits/")) {
      await beforeCommitResponse?.();
      return json({ sha: "f".repeat(40) });
    }
    if (
      url.pathname.startsWith("/repos/") ||
      url.pathname.startsWith("/repositories/")
    )
      return json({
        id: Number(url.pathname.split("/").at(-1)),
        name: "fixture",
        owner: { id: 99, login: "fixture-owner" },
        html_url: "https://github.com/fixture-owner/fixture",
        default_branch: "release",
      });
    throw new Error(`Unexpected GitHub fixture request: ${url.pathname}`);
  },
);
const fixtures = new Client({
  connectionString: process.env.AUTH_TEST_DATABASE_URL,
});
await fixtures.connect();
after(async () => {
  mock.restoreAll();
  await fixtures.end();
  await new Promise<void>((resolve, reject) =>
    host.close((error) => (error ? reject(error) : resolve())),
  );
});

function owner(userId: string) {
  const userInfo: UserInfo = {
    user: {
      object: "user",
      id: userId,
      email: `${userId}@fixture.invalid`,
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
    sessionId: `session_${userId}`,
    accessToken: "fixture-authkit-token",
  };
  return appRouter.createCaller({ userInfo });
}

let nextRepoId = 20000;
async function resourceFixture(userId: string) {
  const project = (
    await fixtures.query<{ id: number }>(
      `INSERT INTO "Projects" (name, "userId", "createdBy") VALUES ('Private project', $1, $1) RETURNING id`,
      [userId],
    )
  ).rows[0]!;
  const repoId = nextRepoId++;
  const app = (
    await fixtures.query<{ id: number }>(
      `INSERT INTO "Apps" ("appName", "projectId", "gitProvider", "repoId", "createdBy") VALUES ('Private app', $1, 'github', $2, $3) RETURNING id`,
      [project.id, repoId, userId],
    )
  ).rows[0]!;
  const deployment = (
    await fixtures.query<{ id: number }>(
      `INSERT INTO "Deployments" ("appId", "repoId", branch, commit, status, env, "userId", "createdBy") VALUES ($1, $2, 'release', 'fixture-commit', 'success', 'production', $3, $3) RETURNING id`,
      [app.id, repoId, userId],
    )
  ).rows[0]!;
  await fixtures.query(
    `INSERT INTO "DeploymentLogs" ("deploymentId", message, "createdBy") VALUES ($1, 'private persisted log', $2)`,
    [deployment.id, userId],
  );
  await fixtures.query(
    `INSERT INTO "FrameworkConfig" ("appId", framework, "rootDirectory", "installCommand", "buildCommand", "startCommand", "outputDirectory", port, "createdBy") VALUES ($1, 'node', './', 'npm ci', 'npm run build', 'node dist/server.js', 'dist', 3000, $2)`,
    [app.id, userId],
  );
  await fixtures.query(
    `INSERT INTO "AppDomains" ("appId", domain, env, "userId", "createdBy") VALUES ($1, $2, 'production', $3, $3)`,
    [app.id, `eligibility-${repoId}.invalid`, userId],
  );
  return {
    projectId: project.id,
    appId: app.id,
    repoId,
    deploymentId: deployment.id,
  };
}

test("app settings and worker inputs exclude foreign domains and build configuration", async () => {
  const userId = "settings-owner";
  const { appId, deploymentId } = await resourceFixture(userId);
  const caller = owner(userId);
  const { getDeployment } =
    await import("@repo/database/access-layer/deployment.dal");
  const before = await caller.app.get({ appId });
  assert.equal(before.frameworkConfig?.port, 3000);
  assert.equal(before.appDomains.length, 1);
  await fixtures.query(
    `UPDATE "FrameworkConfig" SET "createdBy" = 'another-owner' WHERE "appId" = $1`,
    [appId],
  );
  await fixtures.query(
    `UPDATE "AppDomains" SET "userId" = 'another-owner' WHERE "appId" = $1`,
    [appId],
  );

  const app = await caller.app.get({ appId });
  assert.equal(app.frameworkConfig, null);
  assert.deepEqual(app.appDomains, []);
  assert.deepEqual((await caller.project.list())[0]?.apps[0]?.appDomains, []);
  const work = await getDeployment(deploymentId, userId);
  assert.equal(work?.app?.frameworkConfig, null);
  assert.deepEqual(work?.app?.appDomains, []);
});

test("an app rename and its build settings require the same current owner", async () => {
  const userId = "rename-owner";
  const { appId } = await resourceFixture(userId);
  const caller = owner(userId);
  const input = {
    ...frameworkConfig,
    appId,
    appName: "Saved name",
    port: 8080,
  };
  await caller.app.updateConfig(input);
  await fixtures.query(
    `UPDATE "FrameworkConfig" SET "createdBy" = 'another-owner' WHERE "appId" = $1`,
    [appId],
  );
  await assert.rejects(
    caller.app.updateConfig({ ...input, appName: "Rejected", port: 9090 }),
    { code: "NOT_FOUND" },
  );
  await fixtures.query(
    `UPDATE "FrameworkConfig" SET "createdBy" = $1 WHERE "appId" = $2`,
    [userId, appId],
  );
  const saved = await caller.app.get({ appId });
  assert.equal(saved.appName, "Saved name");
  assert.equal(saved.frameworkConfig?.port, 8080);
});

async function waitForBlockedWrite() {
  const deadline = Date.now() + 5000;
  while (true) {
    const result = await fixtures.query(`SELECT 1 FROM pg_stat_activity
      WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`);
    if (result.rowCount) return;
    assert.ok(Date.now() < deadline, "write did not reach the fixture lock");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("an environment write waiting for the project must use the committed owner", async () => {
  const userId = "binding-owner";
  const { projectId, appId } = await resourceFixture(userId);
  const caller = owner(userId);
  await caller.app.addEnvVar({ appId, key: "SAVED", value: "fixture" });
  await fixtures.query("BEGIN");
  let pending;
  try {
    await fixtures.query('SELECT id FROM "Projects" WHERE id = $1 FOR UPDATE', [
      projectId,
    ]);
    await fixtures.query(
      `UPDATE "Projects" SET "userId" = 'changed-owner' WHERE id = $1`,
      [projectId],
    );
    pending = caller.app.addEnvVar({ appId, key: "STALE", value: "fixture" });
    void pending.catch(() => undefined);
    await waitForBlockedWrite();
  } finally {
    await fixtures.query("COMMIT");
  }
  await assert.rejects(pending, { code: "NOT_FOUND" });
  await fixtures.query(`UPDATE "Projects" SET "userId" = $1 WHERE id = $2`, [
    userId,
    projectId,
  ]);
  assert.deepEqual(
    (await caller.app.get({ appId })).envVars.map(({ key }) => key),
    ["SAVED"],
  );
});

test("retirement acknowledgements cannot follow an app to another project owner", async () => {
  const userId = "cleanup-owner";
  const { projectId, appId } = await resourceFixture(userId);
  const { deactivateOwnedApp, saveAppRetirementCleanup } =
    await import("@repo/database/access-layer/app-retirement.dal");
  await deactivateOwnedApp(appId, userId);
  await fixtures.query(
    `UPDATE "Projects" SET "userId" = 'changed-owner' WHERE id = $1`,
    [projectId],
  );
  await saveAppRetirementCleanup(appId, userId, true);
  await fixtures.query(`UPDATE "Projects" SET "userId" = $1 WHERE id = $2`, [
    userId,
    projectId,
  ]);
  const current = await owner(userId).app.retirementStatus({ appId });
  assert.equal(current.retirement?.status, "pending");
});

test("a pooled connection rechecks the current owner for each saved submission", async () => {
  const userId = "submission-owner";
  const { projectId, deploymentId, appId } = await resourceFixture(userId);
  const submissionId = "31a38fc8-cfab-4350-a453-9bbda33211ab";
  await fixtures.query(
    `INSERT INTO "DeploymentDispatches" ("deploymentId", "userId", "submissionId", "requestHash")
    VALUES ($1, $2, $3, 'saved-request')`,
    [deploymentId, userId, submissionId],
  );
  const { database } = await import("@repo/database");
  const { getDeploymentSubmission, getAppDispatches } =
    await import("@repo/database/access-layer/deployment-dispatch.dal");
  // One PostgreSQL transaction keeps all three reads on the same pool connection.
  await database.transaction(async (tx) => {
    const read = (ownerId: string) =>
      getDeploymentSubmission(ownerId, submissionId, tx);
    assert.equal((await read(userId))?.deployment.id, deploymentId);
    assert.equal(await read("other-owner"), undefined);
    await fixtures.query(
      `UPDATE "Projects" SET "userId" = 'other-owner' WHERE id = $1`,
      [projectId],
    );
    assert.equal(Boolean(await read(userId)), false);
  });
  assert.deepEqual(await getAppDispatches(appId, userId), []);
  assert.equal(
    await owner(userId).deployment.submission({ submissionId }),
    null,
  );
});

test("a stale admission cannot create work for a different project owner", async () => {
  const userId = "admission-owner";
  const resource = await resourceFixture(userId);
  const { admitDeploymentEffect } =
    await import("@repo/database/access-layer/deployment-dispatch.dal");
  const submission = {
    userId,
    submissionId: "92d3c7bb-969c-4383-8b15-f70e7cff1d04",
    requestHash: "saved-request",
  };
  await fixtures.query(
    `UPDATE "Projects" SET "userId" = 'changed-owner' WHERE id = $1`,
    [resource.projectId],
  );
  await assert.rejects(
    Effect.runPromise(
      admitDeploymentEffect(
        {
          appId: resource.appId,
          repoId: resource.repoId,
          branch: "release",
          commit: "waiting",
          env: "production",
          userId,
          createdBy: userId,
        },
        submission,
        456,
      ),
    ),
    /App not found/,
  );
  await fixtures.query(`UPDATE "Projects" SET "userId" = $1 WHERE id = $2`, [
    userId,
    resource.projectId,
  ]);
  const caller = owner(userId);
  assert.equal(
    await caller.deployment.submission({
      submissionId: submission.submissionId,
    }),
    null,
  );
  assert.equal(
    (await caller.app.get({ appId: resource.appId })).deployments.length,
    1,
  );
});

test("late worker results leave status, history, cleanup and publication unchanged after ownership changes", async () => {
  const userId = "late-result-owner";
  const { projectId, appId, deploymentId } = await resourceFixture(userId);
  const { updateDeployment, saveDeploymentCleanup } =
    await import("@repo/database/access-layer/deployment.dal");
  const { createDeploymentLogs } =
    await import("@repo/database/access-layer/deployment-logs.dal");
  const { recordPublication, updatePublication } =
    await import("@repo/database/access-layer/deployment-publication.dal");
  const caller = owner(userId);
  await recordPublication(
    { deploymentId, imageId: "fixture-image", imageName: "fixture-image" },
    userId,
  );
  const saved = async () => ({
    deployment: (await caller.app.get({ appId })).deployments[0],
    history: await caller.app.deploymentLogs({ appId, deploymentId }),
    publication: await caller.deployment.publication({ deploymentId }),
  });
  const before = await saved();
  await fixtures.query(
    `UPDATE "Projects" SET "userId" = 'changed-owner' WHERE id = $1`,
    [projectId],
  );
  const results = await Promise.allSettled([
    updateDeployment({ id: deploymentId, status: "failed" }, userId),
    saveDeploymentCleanup(
      deploymentId,
      { status: "complete", artifacts: [] },
      userId,
    ),
    createDeploymentLogs({
      deploymentId,
      message: "late output",
      createdBy: userId,
    }),
    updatePublication(
      deploymentId,
      { status: "published", lastError: null },
      userId,
    ),
  ]);
  await fixtures.query(`UPDATE "Projects" SET "userId" = $1 WHERE id = $2`, [
    userId,
    projectId,
  ]);
  assert.deepEqual(await saved(), before);
  for (const result of results) assert.equal(result.status, "rejected");
});

test("a client read waiting on a changed credential scope cannot record use or return status", async () => {
  const { ClientCredentials, manageCredential, clientStatus } =
    await import("../src/services/service-credentials");
  const ownerId = "credential-scope-owner";
  const { projectId, appId } = await resourceFixture(ownerId);
  const scope = { projectId, serviceId: appId };
  const manage = (action: "read" | "issue") =>
    Effect.runPromise(
      manageCredential(scope, ownerId, { action }).pipe(
        Effect.provide(ClientCredentials.layer),
      ),
    );
  const issued = await manage("issue");
  if (!("secret" in issued)) throw new Error("Expected issued credential");
  const request = {
    projectId: String(projectId),
    serviceId: String(appId),
    environment: "production",
    operation: "status",
  };
  await fixtures.query("BEGIN");
  let pending;
  try {
    await fixtures.query(
      `UPDATE "ServiceClientCredentials" SET "ownerId" = 'changed-owner' WHERE "serviceId" = $1`,
      [appId],
    );
    pending = Effect.runPromise(
      clientStatus(request, `Bearer ${issued.secret}`).pipe(
        Effect.provide(ClientCredentials.layer),
      ),
    );
    void pending.catch(() => undefined);
    await waitForBlockedWrite();
  } finally {
    await fixtures.query("COMMIT");
  }
  assert.equal(await pending, null);
  await fixtures.query(
    `UPDATE "ServiceClientCredentials" SET "ownerId" = $1 WHERE "serviceId" = $2`,
    [ownerId, appId],
  );
  const current = await manage("read");
  assert.ok(current.status === 200 && current.credential);
  assert.equal(current.credential.lastUsedAt, null);
});

test("an outstanding dispatch cannot be claimed or confirmed for a former owner", async () => {
  const userId = "dispatch-owner";
  const { projectId, appId, deploymentId } = await resourceFixture(userId);
  await fixtures.query(
    `INSERT INTO "DeploymentDispatches" ("deploymentId", "userId", "submissionId", "requestHash")
    VALUES ($1, $2, gen_random_uuid(), 'saved-request')`,
    [deploymentId, userId],
  );
  const { claimPendingDispatches, finishDispatch } =
    await import("@repo/database/access-layer/deployment-dispatch.dal");
  const [lease] = await claimPendingDispatches(deploymentId);
  assert.ok(lease);
  await fixtures.query(
    `UPDATE "Projects" SET "userId" = 'changed-owner' WHERE id = $1`,
    [projectId],
  );
  await finishDispatch(lease, "dispatched");
  await fixtures.query(
    `UPDATE "DeploymentDispatches" SET "leaseUntil" = now() - interval '1 second' WHERE "deploymentId" = $1`,
    [deploymentId],
  );
  assert.deepEqual(await claimPendingDispatches(deploymentId), []);
  await fixtures.query(`UPDATE "Projects" SET "userId" = $1 WHERE id = $2`, [
    userId,
    projectId,
  ]);
  const [dispatch] = await owner(userId).deployment.dispatches({ appId });
  assert.equal(dispatch?.state, "pending");
  assert.equal(dispatch?.attempts, 1);
});

test("an active child of an inactive project cannot be read or redeployed", async () => {
  const userId = "retired-project-owner";
  const caller = owner(userId);
  const resource = await resourceFixture(userId);
  assert.equal(
    (await caller.app.get({ appId: resource.appId })).appName,
    "Private app",
  );
  await fixtures.query(
    `UPDATE "Projects" SET "resourceStatus" = 'inactive' WHERE id = $1`,
    [resource.projectId],
  );
  assert.deepEqual(await caller.project.list(), []);
  await assert.rejects(caller.app.get({ appId: resource.appId }), {
    code: "NOT_FOUND",
  });
  await assert.rejects(caller.app.redeploy({ appId: resource.appId }), {
    code: "NOT_FOUND",
  });
});

test("project polling excludes a retired child while preserving its active sibling", async () => {
  const userId = "retired-app-owner";
  const caller = owner(userId);
  const resource = await resourceFixture(userId);
  const sibling = (
    await fixtures.query<{ id: number }>(
      `INSERT INTO "Apps" ("appName", "projectId", "gitProvider", "repoId", "createdBy") VALUES ('Active sibling', $1, 'github', 30000, $2) RETURNING id`,
      [resource.projectId, userId],
    )
  ).rows[0]!;
  assert.equal((await caller.project.list())[0]?.apps.length, 2);
  await fixtures.query(
    `UPDATE "Apps" SET "resourceStatus" = 'inactive' WHERE id = $1`,
    [resource.appId],
  );
  const projects = await caller.project.list();
  assert.deepEqual(
    projects.map((project) => ({
      id: project.id,
      apps: project.apps.map((app) => app.id),
    })),
    [{ id: resource.projectId, apps: [sibling.id] }],
  );
  await assert.rejects(caller.app.get({ appId: resource.appId }), {
    code: "NOT_FOUND",
  });
  assert.equal(
    (await caller.app.get({ appId: sibling.id })).appName,
    "Active sibling",
  );
});

test("a disconnected PostgreSQL request ends without acknowledging the command or raising a server error", async () => {
  const { POST } =
    await import("../src/app/api/projects/[projectId]/services/[serviceId]/postgres/route");
  const serviceId = randomUUID();
  const params = Promise.resolve({ projectId: "1", serviceId });
  const url = `http://web.test/api/projects/1/services/${serviceId}/postgres`;
  const controller = new AbortController();
  const request = new Request(url, {
    method: "POST",
    body: JSON.stringify({ action: "read" }),
    signal: controller.signal,
  });
  const pending = POST(request, { params });
  controller.abort();
  const response = await pending;
  assert.equal(response.status, 499);
  assert.equal(response.body, null);
  assert.equal(response.headers.get("cache-control"), "private, no-store");

  const incomplete = new Request(url, { method: "POST", body: "{}" });
  assert.equal((await POST(incomplete, { params })).status, 400);
});

test("latest-success and runtime logs enforce active ancestry and keep the host credential server-side", async () => {
  const { GET } =
    await import("../src/app/api/apps/[appId]/runtime-logs/route");
  const userId = "runtime-owner";
  const caller = owner(userId);
  const resource = await resourceFixture(userId);
  const logs = () =>
    GET(
      new Request(`http://web.test/api/apps/${resource.appId}/runtime-logs`),
      {
        params: Promise.resolve({ appId: String(resource.appId) }),
      },
    );
  authenticatedUser = userId;
  assert.equal(
    (await caller.app.getLatestSuccessDeployment({ appId: resource.appId }))
      ?.id,
    resource.deploymentId,
  );
  const response = await logs();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("authorization"), null);
  const events: RuntimeLogEvent[] = [];
  await consumeRuntimeLogStream(response.body!, (event) => events.push(event));
  assert.deepEqual(events, [
    { type: "runtime", deploymentId: resource.deploymentId },
    { type: "log", text: "fixture runtime output" },
    { type: "end", reason: "eof" },
  ]);
  const requestsBeforeDenial = hostRequests.length;
  for (const state of [
    "inactive-project",
    "inactive-app",
    "foreign-project",
    "foreign-app",
    "foreign-owner",
    "anonymous",
  ]) {
    await fixtures.query(
      `UPDATE "Projects" SET "resourceStatus" = $1 WHERE id = $2`,
      [
        state === "inactive-project" ? "inactive" : "active",
        resource.projectId,
      ],
    );
    await fixtures.query(
      `UPDATE "Apps" SET "resourceStatus" = $1 WHERE id = $2`,
      [state === "inactive-app" ? "inactive" : "active", resource.appId],
    );
    await fixtures.query(`UPDATE "Projects" SET "userId" = $1 WHERE id = $2`, [
      state === "foreign-project" ? "runtime-foreign" : userId,
      resource.projectId,
    ]);
    await fixtures.query(`UPDATE "Apps" SET "createdBy" = $1 WHERE id = $2`, [
      state === "foreign-app" ? "runtime-foreign" : userId,
      resource.appId,
    ]);
    authenticatedUser =
      state === "anonymous"
        ? null
        : state === "foreign-owner"
          ? "runtime-foreign"
          : userId;
    const requestCaller = authenticatedUser
      ? owner(authenticatedUser)
      : appRouter.createCaller({ userInfo: { user: null } });
    if (authenticatedUser) {
      assert.equal(
        await requestCaller.app.getLatestSuccessDeployment({
          appId: resource.appId,
        }),
        undefined,
        state,
      );
    } else {
      await assert.rejects(
        requestCaller.app.getLatestSuccessDeployment({ appId: resource.appId }),
        { code: "UNAUTHORIZED" },
      );
    }
    const denied = await logs();
    assert.equal(denied.status, state === "anonymous" ? 401 : 404, state);
    assert.doesNotMatch(
      await denied.text(),
      /fixture-host-key|fixture runtime output|private persisted log/,
    );
  }
  assert.equal(hostRequests.length, requestsBeforeDenial);
});

const frameworkConfig = {
  framework: "node",
  rootDirectory: "./",
  installCommand: "npm ci",
  buildCommand: "npm run build",
  startCommand: "node dist/server.js",
  outputDirectory: "dist",
  port: 3000,
};

test("repository-based admission cannot recreate a retired app or bypass an inactive project", async () => {
  for (const state of ["inactive-project", "inactive-app"]) {
    const userId = `admission-${state}`;
    const caller = owner(userId);
    const resource = await resourceFixture(userId);
    await fixtures.query(
      `INSERT INTO "GithubAppInstallations" ("installationId", "userId", "createdBy", state) VALUES (456, $1, $1, 'completed')`,
      [userId],
    );
    const input = {
      repoId: resource.repoId,
      repo: "fixture",
      owner: "fixture-owner",
      branch: "release",
      frameworkConfig,
    };
    const accepted = await caller.deployment.deploy(input);
    assert.equal(accepted.appId, resource.appId);
    assert.equal(
      (await caller.app.get({ appId: resource.appId })).deployments.some(
        (deployment) =>
          deployment.id === accepted.deploymentId &&
          deployment.commit === "f".repeat(40),
      ),
      true,
    );
    if (state === "inactive-project") {
      await fixtures.query(
        `UPDATE "Projects" SET "resourceStatus" = 'inactive' WHERE id = $1`,
        [resource.projectId],
      );
    } else {
      await fixtures.query(
        `UPDATE "Apps" SET "resourceStatus" = 'inactive' WHERE id = $1`,
        [resource.appId],
      );
    }
    const requestsBefore = [hostRequests.length, githubRequests.length];
    await assert.rejects(
      caller.deployment.deploy(input),
      { code: "NOT_FOUND" },
      state,
    );
    assert.deepEqual(
      [hostRequests.length, githubRequests.length],
      requestsBefore,
    );
    const visibleApps = (await caller.project.list()).flatMap(
      (project) => project.apps,
    );
    assert.deepEqual(visibleApps, []);
  }
});

test("queued delivery after retirement cannot start a runtime or alter deployment history", async (t) => {
  const { createDeploymentExecutor } =
    await import("../../worker/src/deployment/execute-deployment");
  const { deploymentFixture } =
    await import("../../worker/test/fixtures/deployment");
  const { createDockerCommandAdapter } =
    await import("../../worker/src/deployment/docker-command-adapter");
  const { getDeployment, updateDeployment } =
    await import("@repo/database/access-layer/deployment.dal");
  const { createDeploymentLogs } =
    await import("@repo/database/access-layer/deployment-logs.dal");
  const docker = await deploymentFixture();
  t.after(docker.close);
  const publicationPersistence =
    await import("@repo/database/access-layer/deployment-publication.dal");
  const persistence = {
    ...publicationPersistence,
    getDeployment,
    updateDeployment,
    createDeploymentLogs,
  };
  const { withAppLifecycle } =
    await import("@repo/database/access-layer/lifecycle");
  const execute = createDeploymentExecutor({
    ...docker.dependencies,
    withAppLifecycle,
    ...persistence,
    ...createDockerCommandAdapter({
      ...persistence,
      getDocker: docker.dependencies.getDocker,
    }),
  });
  for (const state of [
    "inactive-project",
    "inactive-app",
    "foreign-delivery",
    "foreign-project",
    "foreign-app",
    "foreign-deployment",
    "inactive-deployment",
  ]) {
    const userId = `queued-owner-${state}`;
    const caller = owner(userId);
    const resource = await resourceFixture(userId);
    const queued = (
      await fixtures.query<{ id: number }>(
        `INSERT INTO "Deployments" ("appId", "repoId", branch, commit, env, "userId", "createdBy") VALUES ($1, $2, 'release', 'recorded-commit', 'production', $3, $3) RETURNING id`,
        [resource.appId, resource.repoId, userId],
      )
    ).rows[0]!;
    if (state === "inactive-project")
      await fixtures.query(
        `UPDATE "Projects" SET "resourceStatus" = 'inactive' WHERE id = $1`,
        [resource.projectId],
      );
    if (state === "inactive-app")
      await fixtures.query(
        `UPDATE "Apps" SET "resourceStatus" = 'inactive' WHERE id = $1`,
        [resource.appId],
      );
    if (state === "foreign-project")
      await fixtures.query(
        `UPDATE "Projects" SET "userId" = 'another-owner' WHERE id = $1`,
        [resource.projectId],
      );
    if (state === "foreign-app")
      await fixtures.query(
        `UPDATE "Apps" SET "createdBy" = 'another-owner' WHERE id = $1`,
        [resource.appId],
      );
    if (state === "foreign-deployment")
      await fixtures.query(
        `UPDATE "Deployments" SET "userId" = 'another-owner' WHERE id = $1`,
        [queued.id],
      );
    if (state === "inactive-deployment")
      await fixtures.query(
        `UPDATE "Deployments" SET "resourceStatus" = 'inactive' WHERE id = $1`,
        [queued.id],
      );
    await assert.rejects(
      execute({
        userId: state === "foreign-delivery" ? "another-owner" : userId,
        deploymentId: queued.id,
      }),
      /Deployment not found/,
      state,
    );
    await assert.rejects(
      execute({
        userId: state === "foreign-delivery" ? "another-owner" : userId,
        deploymentId: queued.id,
        operation: "cleanup",
      }),
      /Deployment not found/,
      `${state}: cleanup`,
    );
    await assert.rejects(
      execute({
        userId: state === "foreign-delivery" ? "another-owner" : userId,
        deploymentId: queued.id,
        operation: "publish",
      }),
      /Publication not found/,
      `${state}: publication`,
    );
    assert.deepEqual(
      (await docker.docker.listContainers({ all: true }))
        .map((container) => container.Id)
        .sort(),
      ["previous", "unrelated"],
      state,
    );
    assert.equal(docker.images.size, 0, state);
    await fixtures.query(
      `UPDATE "Projects" SET "resourceStatus" = 'active', "userId" = $1 WHERE id = $2`,
      [userId, resource.projectId],
    );
    await fixtures.query(
      `UPDATE "Apps" SET "resourceStatus" = 'active', "createdBy" = $1 WHERE id = $2`,
      [userId, resource.appId],
    );
    await fixtures.query(
      `UPDATE "Deployments" SET "resourceStatus" = 'active', "userId" = $1 WHERE id = $2`,
      [userId, queued.id],
    );
    const unchanged = (
      await caller.app.get({ appId: resource.appId })
    ).deployments.find((deployment) => deployment.id === queued.id);
    assert.equal(unchanged?.status, "queued", state);
    assert.equal(unchanged?.cleanup, null, state);
    const logs = await caller.app.deploymentLogs({
      appId: resource.appId,
      deploymentId: queued.id,
    });
    assert.deepEqual(logs.logs, [], state);
    assert.equal(logs.hasMore, false, state);
  }
});

test("retirement during repository resolution rejects admission before creating or dispatching a deployment", async () => {
  const userId = "retirement-during-admission";
  const caller = owner(userId);
  const resource = await resourceFixture(userId);
  await fixtures.query(
    `INSERT INTO "GithubAppInstallations" ("installationId", "userId", "createdBy", state) VALUES (456, $1, $1, 'completed')`,
    [userId],
  );
  const requestsBefore = hostRequests.length;
  beforeCommitResponse = async () => {
    await fixtures.query(
      `UPDATE "Projects" SET "resourceStatus" = 'inactive' WHERE id = $1`,
      [resource.projectId],
    );
  };
  try {
    await assert.rejects(caller.app.redeploy({ appId: resource.appId }), {
      code: "NOT_FOUND",
    });
  } finally {
    beforeCommitResponse = undefined;
    await fixtures.query(
      `UPDATE "Projects" SET "resourceStatus" = 'active' WHERE id = $1`,
      [resource.projectId],
    );
  }
  assert.equal(hostRequests.length, requestsBefore);
  assert.deepEqual(
    (await caller.app.get({ appId: resource.appId })).deployments.map(
      (deployment) => deployment.id,
    ),
    [resource.deploymentId],
  );
});

test("execution discards an eligible snapshot retired before it acquires the app turn", async (t) => {
  const { createDeploymentExecutor } =
    await import("../../worker/src/deployment/execute-deployment");
  const { deploymentFixture } =
    await import("../../worker/test/fixtures/deployment");
  const { getDeployment, updateDeployment } =
    await import("@repo/database/access-layer/deployment.dal");
  const { createDeploymentLogs } =
    await import("@repo/database/access-layer/deployment-logs.dal");
  const docker = await deploymentFixture();
  t.after(docker.close);
  const userId = "retired-snapshot-owner";
  const resource = await resourceFixture(userId);
  let retireSnapshot = true;
  const publicationPersistence =
    await import("@repo/database/access-layer/deployment-publication.dal");
  const { withAppLifecycle } =
    await import("@repo/database/access-layer/lifecycle");
  const execute = createDeploymentExecutor({
    ...docker.dependencies,
    withAppLifecycle,
    ...publicationPersistence,
    updateDeployment,
    createDeploymentLogs,
    getDeployment: async (id, ownerId) => {
      const snapshot = await getDeployment(id, ownerId);
      // Retire at the persistence boundary after the read took its snapshot.
      if (retireSnapshot) {
        retireSnapshot = false;
        await fixtures.query(
          `UPDATE "Projects" SET "resourceStatus" = 'inactive' WHERE id = $1`,
          [resource.projectId],
        );
      }
      return snapshot;
    },
  });
  await assert.rejects(
    execute({ userId, deploymentId: resource.deploymentId }),
    /Deployment not found/,
  );
  assert.deepEqual(
    (await docker.docker.listContainers({ all: true }))
      .map((container) => container.Id)
      .sort(),
    ["previous", "unrelated"],
  );
  await fixtures.query(
    `UPDATE "Projects" SET "resourceStatus" = 'active' WHERE id = $1`,
    [resource.projectId],
  );
  const deployment = (await owner(userId).app.get({ appId: resource.appId }))
    .deployments[0];
  assert.equal(deployment?.status, "success");
  const history = await owner(userId).app.deploymentLogs({
    appId: resource.appId,
    deploymentId: resource.deploymentId,
  });
  assert.equal(history.hasMore, false);
  assert.ok(history.logs.every((log) => !log.truncated));
  assert.deepEqual(
    history.logs.map((log) => log.message),
    ["private persisted log"],
  );
  assert.equal(deployment?.cleanup, null);
  // Cleanup must also discard a snapshot retired before its app turn, rather
  // than touching Docker, writing history, or claiming a missing ledger.
  retireSnapshot = true;
  await assert.rejects(
    execute({
      userId,
      deploymentId: resource.deploymentId,
      operation: "cleanup",
    }),
    /Deployment not found/,
  );
  assert.deepEqual(
    (await docker.docker.listContainers({ all: true }))
      .map((container) => container.Id)
      .sort(),
    ["previous", "unrelated"],
  );
  assert.equal(docker.images.size, 0);
  await fixtures.query(
    `UPDATE "Projects" SET "resourceStatus" = 'active' WHERE id = $1`,
    [resource.projectId],
  );
  const afterCleanup = (await owner(userId).app.get({ appId: resource.appId }))
    .deployments[0];
  assert.deepEqual(afterCleanup, deployment);
  assert.deepEqual(
    await owner(userId).app.deploymentLogs({
      appId: resource.appId,
      deploymentId: resource.deploymentId,
    }),
    history,
  );
  await publicationPersistence.recordPublication(
    {
      deploymentId: resource.deploymentId,
      imageId: "retired-snapshot-image",
      imageName: "ghcr.io/fixture/retired-snapshot:recorded",
    },
    userId,
  );
  const publicationBefore = await publicationPersistence.getPublication(
    resource.deploymentId,
    userId,
  );
  retireSnapshot = true;
  await assert.rejects(
    execute({
      userId,
      deploymentId: resource.deploymentId,
      operation: "publish",
    }),
    /Publication not found/,
  );
  await fixtures.query(
    `UPDATE "Projects" SET "resourceStatus" = 'active' WHERE id = $1`,
    [resource.projectId],
  );
  assert.deepEqual(
    await publicationPersistence.getPublication(resource.deploymentId, userId),
    publicationBefore,
  );
  assert.deepEqual(
    (await owner(userId).app.get({ appId: resource.appId })).deployments[0],
    deployment,
  );
  assert.deepEqual(
    await owner(userId).app.deploymentLogs({
      appId: resource.appId,
      deploymentId: resource.deploymentId,
    }),
    history,
  );
  assert.equal(docker.images.size, 0);
});

test("foreign and unauthenticated callers receive no private app data or host access", async () => {
  const resource = await resourceFixture("private-resource-owner");
  const requestsBefore = [hostRequests.length, githubRequests.length];
  const foreign = owner("private-resource-foreign");
  const anonymous = appRouter.createCaller({ userInfo: { user: null } });
  for (const [caller, code] of [
    [foreign, "NOT_FOUND"],
    [anonymous, "UNAUTHORIZED"],
  ] as const) {
    const workflows = [
      () => caller.app.get({ appId: resource.appId }),
      () => caller.app.redeploy({ appId: resource.appId }),
      () =>
        caller.app.updateConfig({
          appId: resource.appId,
          appName: "Changed",
          ...frameworkConfig,
        }),
      () =>
        caller.app.addEnvVar({
          appId: resource.appId,
          key: "PRIVATE",
          value: "fixture",
        }),
      () => caller.app.deleteEnvVar({ appId: resource.appId, envVarId: 1 }),
      () => caller.app.delete({ appId: resource.appId }),
    ];
    for (const workflow of workflows)
      await assert.rejects(workflow(), { code });
  }
  assert.deepEqual(await foreign.project.list(), []);
  await assert.rejects(anonymous.project.list(), { code: "UNAUTHORIZED" });
  const input = {
    repoId: resource.repoId,
    repo: "fixture",
    owner: "fixture-owner",
    branch: "release",
  };
  await assert.rejects(anonymous.deployment.deploy(input), {
    code: "UNAUTHORIZED",
  });
  await assert.rejects(foreign.deployment.deploy(input), {
    code: "BAD_REQUEST",
    message: "Framework configuration is required for first time deployment",
  });
  assert.deepEqual(
    [hostRequests.length, githubRequests.length],
    requestsBefore,
  );
  assert.equal(
    (await owner("private-resource-owner").app.get({ appId: resource.appId }))
      .appName,
    "Private app",
  );
});

test("app ownership cannot bypass a foreign parent project and project ownership cannot expose a foreign app", async () => {
  const userId = "mismatched-app-owner";
  const resource = await resourceFixture(userId);
  await fixtures.query(
    `UPDATE "Projects" SET "userId" = 'mismatched-project-owner' WHERE id = $1`,
    [resource.projectId],
  );
  const appOwner = owner(userId);
  const projectOwner = owner("mismatched-project-owner");
  await assert.rejects(appOwner.app.get({ appId: resource.appId }), {
    code: "NOT_FOUND",
  });
  await assert.rejects(projectOwner.app.get({ appId: resource.appId }), {
    code: "NOT_FOUND",
  });
  assert.equal(
    await appOwner.app.getLatestSuccessDeployment({ appId: resource.appId }),
    undefined,
  );
  assert.equal(
    await projectOwner.app.getLatestSuccessDeployment({
      appId: resource.appId,
    }),
    undefined,
  );
  assert.deepEqual(await appOwner.project.list(), []);
  assert.deepEqual(
    (await projectOwner.project.list()).map((project) => ({
      id: project.id,
      apps: project.apps,
    })),
    [{ id: resource.projectId, apps: [] }],
  );
  await assert.rejects(
    appOwner.deployment.deploy({
      repoId: resource.repoId,
      repo: "fixture",
      owner: "fixture-owner",
      branch: "release",
      frameworkConfig,
    }),
    { code: "NOT_FOUND" },
  );
});
