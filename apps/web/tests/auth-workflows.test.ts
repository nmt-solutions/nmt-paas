import { signingKey } from "../../../tests/node-credentials.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { generateKeyPairSync } from "node:crypto";
import { createServer, get } from "node:http";
import { createConnection } from "node:net";
import { json } from "node:stream/consumers";
import { testNode } from "../../../tests/preflight-fixture";
import { privateNodeNetwork } from "../test/console/private-node-network";
import { isolatedNetwork } from "../test/console/private-network-fixture";
import { domainRecords } from "../test/console/domain-records";
import domainSettings from "../src/config/domains.json";
import { after, mock, test } from "node:test";
import type { UserInfo } from "@workos-inc/authkit-nextjs";
import * as Effect from "effect/Effect";
import { Client, Pool } from "pg";
import { hostedIngress } from "../src/services/hosted-ingress";

assert.ok(
  process.env.AUTH_TEST_DATABASE_URL,
  "Run tests through npm run test:auth",
);
const hostRequests: string[] = [];
const workload = testNode();
let listener = workload;
let preflightReply: ((input: unknown) => Promise<unknown>) | undefined;
const host = createServer(async (request, response) => {
  if (listener.challenge(request, response)) return;
  assert.ok(request.headers.authorization?.startsWith("NMT "));
  hostRequests.push(`${request.method} ${request.url}`);
  response.setHeader("content-type", "application/json");
  if (request.url === "/node/preflight") {
    const input = await json(request);
    response.end(
      JSON.stringify(
        preflightReply ? await preflightReply(input) : workload.sign(input),
      ),
    );
    return;
  }
  response.end(
    JSON.stringify({ data: { health: "fixture-ok" }, success: true }),
  );
});
await new Promise<void>((resolve) => host.listen(0, "127.0.0.1", resolve));
const address = host.address();
assert.ok(address && typeof address !== "string");

// Fixture configuration only. Never load a developer's .env in this suite.
Object.assign(process.env, {
  DB_ENV: "development",
  DOTENV_CONFIG_PATH: "__auth_test_no_dotenv__",
  WORKOS_CLIENT_ID: "client_fixture",
  WORKOS_API_KEY: "sk_test_fixture",
  WORKOS_COOKIE_PASSWORD: "fixture-cookie-password-at-least-32-characters",
  NEXT_PUBLIC_WORKOS_REDIRECT_URI: "http://localhost:3000/api/auth/callback",
  GITHUB_APP_ID: "123",
  GITHUB_APP_SLUG: "fixture-app",
  GITHUB_APP_CLIENT_ID: "Iv1.fixture",
  GITHUB_APP_CLIENT_SECRET: "fixture-oauth-secret",
  GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString(),
  ENV_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
  DEV_DATABASE_URL:
    process.env.AUTH_TEST_DATABASE_URL ??
    "postgres://fixture:fixture@127.0.0.1:1/fixture",
  PROD_DATABASE_URL: "postgres://fixture:fixture@127.0.0.1:1/unused",
  BASE_DOMAIN: "fixture.localhost",
  NODE_SIGNING_KEY: signingKey,
  API_BASE_URL: `http://127.0.0.1:${address.port}`,
});

const { appRouter } = await import("../src/trpc/routers/_app");

const sourceRepository = {
  id: 175,
  name: "sales",
  owner: { id: 99, login: "fixture-owner" },
  default_branch: "trunk",
};
let beforeCommitResponse: (() => Promise<void>) | undefined;
let installationAppId = 123;

mock.method(
  globalThis,
  "fetch",
  async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(
      input instanceof Request ? input.url : input.toString(),
    );
    const json = (data: unknown, init?: ResponseInit) => {
      const response = Response.json(data, init);
      Object.defineProperty(response, "url", { value: url.toString() });
      return response;
    };
    if (
      url.hostname === "github.com" &&
      url.pathname === "/login/oauth/access_token"
    ) {
      const body: { code: string } = JSON.parse(String(init?.body));
      if (body.code === "invalid-provider-code") {
        return json({
          error: "bad_verification_code",
          error_description: "fixture-oauth-secret must not escape",
        });
      }
      const paginated =
        body.code === "paginated-code" || body.code === "foreign-page";
      return json({
        access_token: paginated ? "ghu_" + body.code : "ghu_fixture",
        token_type: "bearer",
        scope: "",
      });
    }
    if (url.hostname === "foreign-page.invalid") {
      return json({
        total_count: 1,
        installations: [{ id: 456, app_id: 123, suspended_at: null }],
      });
    }
    assert.equal(
      url.hostname,
      "api.github.com",
      "Only fixture GitHub requests are allowed",
    );
    if (url.pathname === "/user/installations") {
      const token = new Headers(init?.headers).get("authorization");
      if (token === "token ghu_foreign-page") {
        return json(
          { total_count: 1, installations: [] },
          {
            headers: {
              link: '<https://foreign-page.invalid/user/installations?page=2>; rel="next"',
            },
          },
        );
      }
      if (
        token === "token ghu_paginated-code" &&
        !url.searchParams.has("page")
      ) {
        return json(
          {
            total_count: 2,
            installations: [{ id: 111, app_id: 123, suspended_at: null }],
          },
          {
            headers: {
              link: '<https://api.github.com/user/installations?per_page=100&page=2>; rel="next"',
            },
          },
        );
      }
      assert.ok(
        token === "token ghu_fixture" || token === "token ghu_paginated-code",
      );
      return json({
        total_count: 1,
        installations: [{ id: 456, app_id: 123, suspended_at: null }],
      });
    }
    if (url.pathname === "/apps/fixture-app") {
      return json({ id: 123, name: "Fixture App", slug: "fixture-app" });
    }
    if (/^\/app\/installations\/\d+\/access_tokens$/.test(url.pathname)) {
      return json(
        { token: "ghs_fixture", expires_at: "2099-01-01T00:00:00Z" },
        { status: 201 },
      );
    }
    if (/^\/app\/installations\/\d+$/.test(url.pathname)) {
      return json({
        id: Number(url.pathname.split("/").at(-1)),
        app_id: installationAppId,
        account: url.pathname.endsWith("/462")
          ? { id: 101, login: "different-installation" }
          : { id: 99, login: "fixture-owner" },
        suspended_by: null,
        suspended_at: url.pathname.endsWith("/460")
          ? "2026-12-01T00:00:00Z"
          : null,
      });
    }
    if (url.pathname === "/installation/repositories") {
      return json({ total_count: 1, repositories: [sourceRepository] });
    }
    const sourcePath = "/repos/fixture-owner/sales/";
    if (url.pathname.startsWith(sourcePath + "branches/")) {
      const name = url.pathname.split("/").at(-1);
      switch (name) {
        case "moved":
        case "trunk":
          return json({ name: "trunk", commit: { sha: "a".repeat(40) } });
        case "unreadable":
          return json({ name, commit: { sha: "b".repeat(40) } });
        case "mismatch":
          return json({ name, commit: { sha: "c".repeat(40) } });
        case "deleted":
          return json({ name, commit: { sha: "0".repeat(40) } });
        default:
          return json({ message: "Provider detail" }, { status: 404 });
      }
    }
    if (url.pathname.startsWith(sourcePath + "commits/")) {
      await beforeCommitResponse?.();
      const sha = url.pathname.split("/").at(-1);
      if (sha === "b".repeat(40)) {
        return json({ message: "Provider detail" }, { status: 404 });
      }
      return json({ sha: sha === "c".repeat(40) ? "d".repeat(40) : sha });
    }
    throw new Error(
      `Unexpected GitHub fixture request: ${init?.method} ${url.pathname}`,
    );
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

function owner(userId: string, permissions: string[] = [], verified = false) {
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
    permissions,
  };
  return appRouter.createCaller({ userInfo, verified });
}

test("an AuthKit context without a user cannot enter protected workflows", async () => {
  const caller = appRouter.createCaller({ userInfo: { user: null } });
  const workflows = [
    () => caller.account.plan(),
    () => caller.project.list(),
    () => caller.project.appStatuses(),
    () => caller.project.create({ name: "Studio", services: [] }),
    () =>
      caller.project.addServices({
        projectId: 1,
        services: [{ kind: "job", name: "Sync" }],
      }),
    () => caller.project.deleteProject({ projectId: 1 }),
    () => caller.app.get({ appId: 1 }),
    () => caller.app.getLatestSuccessDeployment({ appId: 1 }),
    () => caller.app.delete({ appId: 1 }),
    () => caller.app.redeploy({ appId: 1 }),
    () => caller.github.connectGithub(),
    () =>
      caller.github.verifyGithubInstall({
        installationId: "456",
        state: "a".repeat(64),
        code: "fixture",
      }),
    () =>
      caller.deployment.deploy({
        repoId: 1,
        repo: "fixture",
        owner: "fixture",
      }),
    () => caller.admin.runtimes(),
    () =>
      caller.admin.operate({
        targetId: "977aec51-b5bb-4189-8efa-65e26f128c41",
        runtimeId: "a".repeat(64),
        action: "inspect" as const,
        previous: null,
      }),
  ];
  for (const workflow of workflows)
    await assert.rejects(workflow(), { code: "UNAUTHORIZED" });
});

test("project and service names must be nonempty, single-line text", async () => {
  const caller = owner("invalid-definitions");

  for (const name of [
    "  ",
    "a".repeat(81),
    "line\nbreak",
    "invalid\u0000text",
  ]) {
    await assert.rejects(caller.project.create({ name, services: [] }), {
      code: "BAD_REQUEST",
    });
    await assert.rejects(
      caller.project.create({
        name: "Studio",
        services: [{ name, kind: "job" }],
      }),
      { code: "BAD_REQUEST" },
    );
  }
  assert.deepEqual(await caller.project.list(), []);
});

test("each project keeps its own production environment when adding services", async () => {
  const caller = owner("production-owner");
  const first = await caller.project.create({ name: "First", services: [] });
  await caller.project.create({ name: "Second", services: [] });
  const projects = await caller.project.list();
  const environments = projects.map(
    (project) => project.productionEnvironmentId,
  );
  assert.equal(new Set(environments).size, 2);
  for (const id of environments) {
    assert.match(id, /^[0-9a-f-]{36}$/);
  }

  await caller.project.addServices({
    projectId: first.id,
    services: [{ kind: "job", name: "Reports" }],
  });
  const reloaded = await caller.project.list();
  for (const project of projects) {
    const saved = reloaded.find((item) => item.id === project.id);
    assert.equal(
      saved?.productionEnvironmentId,
      project.productionEnvironmentId,
    );
  }
});

async function sourceProject(userId: string) {
  const caller = owner(userId);
  await fixtures.query(
    `INSERT INTO "GithubAppInstallations" ("userId", "createdBy", "installationId", state)
      VALUES ($1, $1, 456, 'completed')`,
    [userId],
  );
  await caller.project.create({
    name: "Orders",
    services: [
      { kind: "job", name: "Invoices" },
      { kind: "database", name: "Sales" },
    ],
  });
  const [project] = await caller.project.list();
  const job = project?.services.find((item) => item.kind === "job");
  const database = project?.services.find((item) => item.kind === "database");
  assert.ok(project && job && database);
  const input = {
    projectId: project.id,
    serviceId: job.id,
    repoId: 175,
    branch: null,
    rootDirectory: "jobs",
    installCommand: "npm ci",
    buildCommand: "npm run build",
    startCommand: "npm start",
  };
  const saved = async () => {
    const [current] = await caller.project.list();
    return current?.services.find((item) => item.id === job.id)?.source;
  };
  return { caller, input, saved, databaseId: database.id };
}

test("only the active app owner can change its port and a command edit preserves it", async () => {
  const { caller, input, databaseId } = await sourceProject("app-ports");
  await caller.project.addServices({
    projectId: input.projectId,
    services: [{ kind: "backend", name: "Inventory" }],
  });
  const [project] = await caller.project.list();
  const app = project?.services.find((service) => service.kind === "backend");
  assert.ok(app);
  const source = { ...input, serviceId: app.id, rootDirectory: "api" };
  await caller.project.saveSource({ ...source, port: 8123, nodeVersion: "22" });

  for (const port of [0, 1023, 65536, 8080.5]) {
    await assert.rejects(caller.project.saveSource({ ...source, port }), {
      code: "BAD_REQUEST",
    });
  }
  for (const serviceId of [input.serviceId, databaseId]) {
    await assert.rejects(
      caller.project.saveSource({ ...source, serviceId, port: 8123 }),
      { code: "NOT_FOUND" },
    );
  }
  await assert.rejects(
    owner("other-ports").project.saveSource({ ...source, port: 9000 }),
    { code: "NOT_FOUND" },
  );
  // Requests from before the port field was introduced still save commands.
  await caller.project.saveSource({ ...source, startCommand: "node api.js" });
  const [saved] = await caller.project.list();
  const selection = saved?.services.find(
    (service) => service.id === app.id,
  )?.source;
  assert.equal(selection?.startCommand, "node api.js");
  assert.equal(selection.port, 8123);
  assert.equal(selection.nodeVersion, "22");
});

test("a job owner can set a Node range, pin a patch or return to repository settings", async () => {
  const { caller, input, saved } = await sourceProject("job-node");
  for (const nodeVersion of ["22.x", "24.12.0", ">=20 <23", "lts/*"]) {
    await caller.project.saveSource({ ...input, nodeVersion });
    assert.equal((await saved())?.nodeVersion, nodeVersion);
  }
  await caller.project.saveSource({ ...input, nodeVersion: "" });
  assert.equal((await saved())?.nodeVersion, undefined);
});

test("a suspended GitHub installation cannot replace a saved production source", async () => {
  const { caller, input, saved } = await sourceProject("source-suspended");
  await caller.project.saveSource(input);
  const source = await saved();
  assert.equal(source?.branch, null);
  assert.equal(source?.resolvedBranch, "trunk");
  assert.equal(source?.commit, "a".repeat(40));
  await fixtures.query(`UPDATE "GithubAppInstallations" SET "installationId" = 460
    WHERE "userId" = 'source-suspended'`);
  await assert.rejects(
    caller.project.saveSource({ ...input, rootDirectory: "other" }),
    { code: "FORBIDDEN" },
  );
  assert.deepEqual(await saved(), source);
});

test("source settings reject invalid paths and attempts to override production or GitHub identity", async () => {
  const { caller, input, saved } = await sourceProject("invalid-source");
  for (const changes of [
    { rootDirectory: "../sales" },
    { rootDirectory: "apps/../../other" },
    { rootDirectory: "/etc" },
    { rootDirectory: "C:\\other" },
    { branch: "release/../trunk" },
    { branch: "  " },
    { nodeVersion: "https://example.com/node" },
    { nodeVersion: "22\nRUN whoami" },
    { nodeVersion: "node:latest" },
    { buildCommand: "first\nsecond" },
    { commit: "f".repeat(40) },
    { installationId: 456 },
    { environment: "preview" },
    { environment: "staging" },
  ]) {
    await assert.rejects(caller.project.saveSource({ ...input, ...changes }), {
      code: "BAD_REQUEST",
    });
  }
  assert.equal(await saved(), null);
});

test("a production source needs an installed repository, an exact branch and a readable matching commit", async () => {
  const { caller, input, saved } = await sourceProject("source-commit");
  await caller.project.saveSource(input);
  const prior = await saved();
  assert.ok(prior);
  for (const change of [
    { repoId: 176 },
    { branch: "missing" },
    { branch: "moved" },
    { branch: "unreadable" },
    { branch: "mismatch" },
    { branch: "deleted" },
  ]) {
    await assert.rejects(caller.project.saveSource({ ...input, ...change }), {
      code: "FORBIDDEN",
      message: /^(?!.*Provider detail).*GitHub access/,
    });
    assert.deepEqual(await saved(), prior);
  }
});

test("only the active owner can configure a code service from their installation", async () => {
  const { caller, input, saved, databaseId } =
    await sourceProject("source-owner");
  const other = await sourceProject("foreign-owner");
  await assert.rejects(other.caller.project.saveSource(input), {
    code: "NOT_FOUND",
  });
  await assert.rejects(
    other.caller.project.saveSource({
      ...input,
      projectId: other.input.projectId,
    }),
    { code: "NOT_FOUND" },
  );
  await assert.rejects(
    caller.project.saveSource({ ...input, serviceId: databaseId }),
    { code: "NOT_FOUND" },
  );
  await fixtures.query(`UPDATE "GithubAppInstallations" SET "installationId" = 462
    WHERE "userId" = 'source-owner'`);
  await assert.rejects(caller.project.saveSource(input), { code: "FORBIDDEN" });
  assert.equal(await saved(), null);
  await caller.project.deleteProject({ projectId: input.projectId });
  await assert.rejects(caller.project.saveSource(input), { code: "NOT_FOUND" });
  assert.deepEqual(await caller.project.list(), []);
});

test("ownership and connection changes during a GitHub read prevent a stale source write", async () => {
  const { caller, input, saved } = await sourceProject("source-race");
  const original = await caller.project.saveSource(input);
  assert.equal(original.id, input.serviceId);
  const previous = await saved();
  const edit = { ...input, rootDirectory: "other" };
  try {
    beforeCommitResponse = async () => {
      await fixtures.query(
        `UPDATE "Projects" SET "userId" = 'source-buyer' WHERE id = $1`,
        [input.projectId],
      );
    };
    await assert.rejects(caller.project.saveSource(edit), {
      code: "NOT_FOUND",
    });
    assert.deepEqual(await caller.project.list(), []);
    assert.deepEqual(
      (await owner("source-buyer").project.list())[0]?.services,
      [],
    );
    await fixtures.query(
      `UPDATE "Projects" SET "userId" = 'source-race' WHERE id = $1`,
      [input.projectId],
    );
    assert.deepEqual(await saved(), previous);

    beforeCommitResponse = async () => {
      await fixtures.query(`UPDATE "GithubAppInstallations" SET "installationId" = 457
        WHERE "userId" = 'source-race'`);
    };
    await assert.rejects(caller.project.saveSource(edit), {
      code: "FORBIDDEN",
    });
    assert.deepEqual(await saved(), previous);
  } finally {
    beforeCommitResponse = undefined;
  }
});

test("a repeated singleton rolls back the entire new project", async () => {
  const caller = owner("duplicate-project-service");
  for (const kind of ["frontend", "backend", "database"] as const) {
    await assert.rejects(
      caller.project.create({
        name: "Invoices",
        services: [
          { kind: "job", name: "Send" },
          { kind, name: "One" },
          { kind, name: "Two" },
        ],
      }),
      { code: "CONFLICT" },
    );
  }
  assert.deepEqual(await caller.project.list(), []);
});

test("concurrent requests claim each project singleton once and roll back the losing jobs", async () => {
  const caller = owner("concurrent-service-owner");
  const project = await caller.project.create({ name: "Store", services: [] });
  const expected = new Set<string>();

  for (const kind of ["frontend", "backend", "database"] as const) {
    const requests = Array.from({ length: 12 }, (_, index) =>
      caller.project.addServices({
        projectId: project.id,
        services: [
          { kind: "job", name: `Sync ${kind} ${index}` },
          { kind, name: `${kind} ${index}` },
        ],
      }),
    );
    const results = await Promise.allSettled(requests);
    const winners = results.filter((result) => result.status === "fulfilled");
    assert.equal(winners.length, 1);
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected") {
        assert.equal(result.reason.code, "CONFLICT");
      } else {
        expected.add(`${kind} ${index}`);
        expected.add(`Sync ${kind} ${index}`);
      }
    }
  }

  const [saved] = await caller.project.list();
  assert.ok(saved);
  assert.equal(saved.services.length, 6);
  assert.deepEqual(
    new Set(saved.services.map((service) => service.name)),
    expected,
  );
});

test("only the active project owner can add services and a changed owner cannot see prior definitions", async () => {
  const first = owner("original-project-owner");
  const other = owner("other-project-owner");
  const project = await first.project.create({
    name: "Shop",
    services: [{ name: "Private backend", kind: "backend" }],
  });
  const input = {
    projectId: project.id,
    services: [{ name: "Sync", kind: "job" }],
  } as const;
  await assert.rejects(other.project.addServices(input), { code: "NOT_FOUND" });
  assert.deepEqual(await other.project.list(), []);

  await fixtures.query(
    `UPDATE "Projects" SET "userId" = 'other-project-owner' WHERE id = $1`,
    [project.id],
  );
  await assert.rejects(first.project.addServices(input), { code: "NOT_FOUND" });
  assert.deepEqual(await first.project.list(), []);
  assert.deepEqual((await other.project.list())[0]?.services, []);

  await fixtures.query(
    `UPDATE "Projects" SET "userId" = 'original-project-owner' WHERE id = $1`,
    [project.id],
  );
  assert.equal((await first.project.list())[0]?.services.length, 1);
  await first.project.deleteProject({ projectId: project.id });
  await assert.rejects(first.project.addServices(input), { code: "NOT_FOUND" });
  assert.deepEqual(await first.project.list(), []);
});

test("service retirement is scoped, concurrent and cannot retire a replacement on replay", async () => {
  const caller = owner("retiring-owner");
  const backend = { kind: "backend", name: "Inventory" } as const;
  await caller.project.create({
    name: "Shop",
    services: [backend, { kind: "database", name: "Orders" }],
  });
  const [project] = await caller.project.list();
  assert.ok(project);
  const service = project.services.find((item) => item.kind === "backend")!;
  const sibling = project.services.find((item) => item.kind === "database")!;
  const target = {
    projectId: project.id,
    environmentId: project.productionEnvironmentId,
    serviceId: service.id,
  };
  const retire = () => caller.project.retireService(target);
  await assert.rejects(owner("stranger").project.retireService(target), {
    code: "NOT_FOUND",
  });
  await assert.rejects(
    caller.project.retireService({ ...target, environmentId: sibling.id }),
    { code: "NOT_FOUND" },
  );
  await assert.rejects(
    caller.project.retireService({ ...target, ...{ volumeId: sibling.id } }),
    { code: "BAD_REQUEST" },
  );
  const results = await Promise.all([retire(), retire(), retire()]);
  assert.deepEqual(
    results.map((item) => item.pending),
    [0, 0, 0],
  );
  await caller.project.addServices({
    projectId: project.id,
    services: [backend],
  });
  await retire();
  const [saved] = await caller.project.list();
  assert.ok(saved);
  assert.equal(saved.services.length, 2);
  assert.ok(saved.services.some((item) => item.id === sibling.id));
  assert.ok(!saved.services.some((item) => item.id === service.id));
  assert.deepEqual(saved.retiredServices, [
    {
      id: service.id,
      name: service.name,
      kind: service.kind,
      pending: 0,
      credentialsPending: false,
    },
  ]);
});

test("service retirement withdraws the verified route and both directions of private access", async (t) => {
  await using dns = await domainRecords();
  const original = { ...domainSettings };
  t.after(() => Object.assign(domainSettings, original));
  Object.assign(domainSettings, {
    verification: true,
    nameservers: [dns.address],
  });
  const caller = owner("retire-routes").project;
  const { id: projectId } = await caller.create({
    name: "Warehouse",
    services: [
      { name: "Shop", kind: "frontend" },
      { name: "API", kind: "backend" },
      { name: "Records", kind: "database" },
    ],
  });
  const [project] = await caller.list();
  assert.ok(project);
  const target = (kind: string) => ({
    projectId,
    serviceId: project.services.find((item) => item.kind === kind)!.id,
  });
  const api = target("backend");
  const shop = target("frontend");
  const environmentId = project.productionEnvironmentId;
  const grant = {
    ...shop,
    environmentId,
    targetId: api.serviceId,
    port: 8080,
    enabled: true,
    version: 0,
  } as const;
  await caller.changeBinding(grant);
  const records = {
    ...grant,
    targetId: target("database").serviceId,
    port: 5432,
  } as const;
  await caller.changeBinding(records);
  await caller.changeBinding({ ...records, ...api });

  const domain = "warehouse.customer.test";
  async function claim(service: typeof api) {
    await caller.changeDomain({
      ...service,
      environmentId,
      action: "add",
      domain,
    });
    const { id } = (await caller.domains(service)).entries[0]!;
    dns.records.set("_nmt." + domain, ["nmt-verification=" + id]);
    const verify = () =>
      caller.changeDomain({ ...service, environmentId, id, action: "verify" });
    await verify();
    assert.equal((await caller.domains(service)).entries[0]?.current, true);
    return verify;
  }
  const verify = await claim(api);
  const targetService = { ...api, environmentId };
  await caller.retireService(targetService);
  await assert.rejects(verify(), { code: "NOT_FOUND" });
  await assert.rejects(caller.changeBinding(grant), { code: "NOT_FOUND" });
  await assert.rejects(caller.privateBindings(api), { code: "NOT_FOUND" });
  await assert.rejects(caller.hardware(api), { code: "NOT_FOUND" });
  await assert.rejects(
    caller.releaseStatus({ ...api, requestId: crypto.randomUUID() }),
    { code: "NOT_FOUND" },
  );
  const remaining = (await caller.privateBindings(shop)).targets;
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0]?.enabled, true);
  assert.equal(remaining[0]?.id, records.targetId);
  await claim(shop);
  await caller.retireService(targetService);
  assert.equal((await caller.domains(shop)).entries[0]?.current, true);
});

test("only one current service can verify a name, including across legacy imports", async (t) => {
  await using dns = await domainRecords();
  const original = { ...domainSettings };
  t.after(() => {
    Object.assign(domainSettings, original);
  });
  Object.assign(domainSettings, {
    verification: true,
    nameservers: [dns.address],
  });
  const domain = "portal.customer.test";
  async function request(userId: string) {
    const caller = owner(userId);
    const { id: projectId } = await caller.project.create({
      name: "Portal",
      services: [{ kind: "frontend", name: "Shop" }],
    });
    const [project] = await caller.project.list();
    const serviceId = project!.services[0]!.id;
    const read = () => caller.project.domains({ projectId, serviceId });
    const { environmentId, verification } = await read();
    assert.equal(verification, true);
    const scope = { projectId, serviceId, environmentId };
    await caller.project.changeDomain({
      ...scope,
      action: "add",
      domain: domain.toUpperCase(),
    });
    const [claim] = (await read()).entries;
    assert.ok(claim);
    const input = { ...scope, id: claim.id };
    return {
      caller,
      read,
      scope,
      input,
      proof: "nmt-verification=" + claim.id,
      verify: () => caller.project.changeDomain({ ...input, action: "verify" }),
      remove: () => caller.project.changeDomain({ ...input, action: "remove" }),
    };
  }

  const first = await request("owner_one");
  const second = await request("owner_two");
  assert.notEqual(first.proof, second.proof);
  dns.records.set("_nmt." + domain, [first.proof, second.proof]);
  await Promise.all([first.verify(), second.verify()]);
  const winner = (await first.read()).entries[0]?.current ? first : second;
  const loser = winner === first ? second : first;
  assert.equal((await winner.read()).entries[0]?.current, true);
  assert.equal((await loser.read()).entries[0]?.failure, "conflict");
  await assert.rejects(
    loser.caller.project.changeDomain({ ...winner.input, action: "remove" }),
    { code: "NOT_FOUND" },
  );

  const app = await fixtures.query(
    `INSERT INTO "Apps" ("appName","projectId","repoId","gitProvider","createdBy")
    VALUES ('catalog',$1,1,'github','owner_one') RETURNING id`,
    [first.scope.projectId],
  );
  const legacy = () =>
    fixtures.query(
      `INSERT INTO "AppDomains" ("appId",domain,env,"userId","createdBy")
    VALUES ($1,'PORTAL.Customer.test.','production','owner_one','owner_one')`,
      [app.rows[0].id],
    );
  await assert.rejects(legacy(), { code: "23505" });
  await winner.remove();
  await assert.rejects(winner.verify(), { code: "NOT_FOUND" });
  await legacy();
  await loser.verify();
  assert.equal((await loser.read()).entries[0]?.failure, "conflict");
});

test(
  "a delayed domain check cannot keep routing eligible or resurrect revoked proof",
  { timeout: 15000 },
  async (t) => {
    await using dns = await domainRecords();
    const original = { ...domainSettings };
    t.after(() => {
      Object.assign(domainSettings, original);
    });
    Object.assign(domainSettings, {
      verification: true,
      nameservers: [dns.address],
    });
    const caller = owner("check_owner");
    const { id: projectId } = await caller.project.create({
      name: "Shop",
      services: [
        { kind: "frontend", name: "Store" },
        { kind: "database", name: "Books" },
      ],
    });
    const services = (await caller.project.list())[0]!.services;
    const serviceId = services.find((item) => item.kind === "frontend")!.id;
    const read = () => caller.project.domains({ projectId, serviceId });
    const { environmentId } = await read();
    const scope = { projectId, serviceId, environmentId };
    const domain = "store.customer.test";
    const add = { ...scope, domain, action: "add" } as const;
    await assert.rejects(
      caller.project.changeDomain({ ...add, environmentId: serviceId }),
      { code: "NOT_FOUND" },
    );
    await assert.rejects(
      caller.project.changeDomain({
        ...add,
        serviceId: services.find((item) => item.kind === "database")!.id,
      }),
      { code: "NOT_FOUND" },
    );
    const forged = { ...add, port: 8080, url: "http://127.0.0.1/" };
    await assert.rejects(caller.project.changeDomain(forged), {
      code: "BAD_REQUEST",
    });
    await caller.project.changeDomain(add);
    const id = (await read()).entries[0]!.id;
    const verify = () =>
      caller.project.changeDomain({ ...scope, id, action: "verify" });
    dns.records.set("_nmt." + domain, ["nmt-verification=" + id]);
    await verify();
    assert.equal((await read()).entries[0]?.current, true);
    const held = dns.holdNextReply();
    const pending = verify();
    const release = await held;
    const during = await read();
    await caller.project.changeDomain({ ...scope, id, action: "remove" });
    await caller.project.changeDomain(add);
    release();
    await assert.rejects(pending, { code: "NOT_FOUND" });
    assert.equal(during.entries[0]?.current, false);
    const replacement = (await read()).entries[0]!;
    assert.notEqual(replacement.id, id);
    assert.equal(replacement.current, false);
    await caller.project.changeDomain({
      ...scope,
      id: replacement.id,
      action: "verify",
    });
    assert.equal((await read()).entries[0]?.failure, "record");
  },
);

async function quarantineBackend(target: {
  ownerId: string;
  projectId: number;
  environmentId: string;
  serviceId: string;
}) {
  const requestId = crypto.randomUUID();
  await fixtures.query(
    `WITH node AS (
       INSERT INTO "WorkloadNodes" ("ownerId",name,"hostId","publicKey","bundleDigest")
       VALUES ('recovery-operator','Fixture',$1,$2,repeat('3',64)) RETURNING id)
     INSERT INTO "ResourceStarts"
       ("ownerId","requestId","projectId","environmentId","serviceId",workload,
        hardware,state,deadline,plan,"nodeId","nodeRevision",allocation)
     SELECT $3,$4,$5,$6,$7,'backend','{}','recovery',now(),'Free',node.id,1,'{}' FROM node`,
    [
      testNode().publicKey,
      testNode().publicKey,
      target.ownerId,
      requestId,
      target.projectId,
      target.environmentId,
      target.serviceId,
    ],
  );
  return () =>
    fixtures.query('DELETE FROM "ResourceStarts" WHERE "requestId"=$1', [
      requestId,
    ]);
}

test("domain ownership, the immediate proxy and a current ready attachment are all required for HTTPS", async (t) => {
  const ownerId = "ingress_user";
  const caller = owner(ownerId);
  const { id: projectId } = await caller.project.create({
    name: "Portal",
    services: [{ kind: "backend", name: "Shop" }],
  });
  const serviceId = (await caller.project.list())[0]!.services[0]!.id;
  const { environmentId } = await caller.project.domains({
    projectId,
    serviceId,
  });
  const domain = "api.customer.test";
  await caller.project.changeDomain({
    projectId,
    serviceId,
    environmentId,
    action: "add",
    domain,
  });
  const [claim] = (await caller.project.domains({ projectId, serviceId }))
    .entries;
  await fixtures.query(
    'INSERT INTO "DomainNames" (domain,"serviceDomainId","verifiedAt") VALUES ($1,$2,now())',
    [domain, claim!.id],
  );
  const pool = new Pool({
    connectionString: process.env.AUTH_TEST_DATABASE_URL,
  });
  t.after(() => pool.end());
  const traffic: string[] = [];
  let finishReport: (() => void) | undefined;
  const backend = createServer((req, res) => {
    traffic.push(req.url!);
    if (req.url === "/stream") {
      res.write("first");
      finishReport = () => res.end("not delivered");
      return;
    }
    if (req.url === "/health") {
      res.end(Buffer.alloc(625000, 97));
      return;
    }
    res.end(JSON.stringify(req.headers));
  });
  backend.listen(0, "127.0.0.1");
  await once(backend, "listening");
  t.after(() => {
    backend.close();
  });
  const backendAddress = backend.address();
  assert.ok(backendAddress && typeof backendAddress !== "string");
  const target = {
    ownerId,
    projectId,
    serviceId,
    environmentId,
    port: 8080,
    signal: new AbortController().signal,
    open: () =>
      createConnection({ host: "127.0.0.1", port: backendAddress.port }),
  };
  const policy = {
    ...domainSettings,
    verification: true,
    routing: true,
    consoleHost: "console.customer.test",
    hostedZone: "apps.example.test",
    trustedProxies: ["::1"],
  };
  const activation = { publicWorkloads: true };
  const ingress = createServer(
    hostedIngress(pool, activation, policy, [target]),
  );
  ingress.listen(0, "127.0.0.1");
  await once(ingress, "listening");
  t.after(() => {
    ingress.close();
  });
  const address = ingress.address();
  assert.ok(address && typeof address !== "string");
  const ingressPort = address.port;

  function visit(
    extra: Record<string, string> = {},
    path = "/stock",
    method = "GET",
  ) {
    return new Promise<{ status: number | undefined; body: string }>(
      (resolve, reject) => {
        get(
          {
            host: "127.0.0.1",
            port: ingressPort,
            path,
            method,
            headers: {
              host: domain,
              "x-forwarded-proto": "https",
              "x-forwarded-host": domain,
              "x-forwarded-for": "::1",
              cookie: "__Host-nmt-session=synthetic",
              ...extra,
            },
          },
          (res) => {
            let body = "";
            res.on("data", (data) => {
              body += data;
            });
            res.on("end", () => resolve({ status: res.statusCode, body }));
          },
        ).on("error", reject);
      },
    );
  }
  assert.equal((await visit()).status, 404);
  policy.trustedProxies = ["127.0.0.1"];
  const accepted = await visit();
  assert.equal(accepted.status, 200);
  const headers = JSON.parse(accepted.body);
  assert.equal(headers.host, domain);
  assert.equal(headers.cookie, undefined);
  assert.equal(headers["x-forwarded-for"], undefined);
  const before = await caller.account.plan();
  assert.equal(before.capacity.outboundBytes, Buffer.byteLength(accepted.body));
  // Neither the path nor caller-supplied headers grant management authority.
  const started = performance.now();
  const downloads = await Promise.all([
    visit({ "x-nmt-health": "true" }, "/health"),
    visit({ "x-nmt-private": "true" }, "/health"),
  ]);
  assert.ok(performance.now() - started >= 1000);
  for (const reply of downloads) {
    assert.equal(reply.status, 200);
    assert.equal(reply.body.length, 625000);
  }
  const after = await caller.account.plan();
  assert.equal(
    after.capacity.outboundBytes,
    before.capacity.outboundBytes + 1250000,
  );
  assert.deepEqual(after.balance, before.balance);
  await t.test(
    "disconnects preserve only released bytes and a full month stops new public calls",
    async () => {
      const stream = get({
        host: "127.0.0.1",
        port: ingressPort,
        path: "/stream",
        headers: {
          host: domain,
          "x-forwarded-proto": "https",
          "x-forwarded-host": domain,
        },
      });
      const [reply] = await once(stream, "response");
      const [chunk] = await once(reply, "data");
      assert.equal(chunk.toString(), "first");
      reply.destroy();
      await once(reply, "close");
      finishReport!();
      assert.equal(
        (await caller.account.plan()).capacity.outboundBytes,
        after.capacity.outboundBytes + 5,
      );
      await fixtures.query(
        `UPDATE "PublicTransfers" SET bytes=5000000000 WHERE "ownerId"=$1`,
        [ownerId],
      );
      assert.equal((await visit()).status, 429);
      assert.deepEqual(traffic, ["/stock", "/health", "/health", "/stream"]);
      const probe = await visit({}, "/", "HEAD");
      assert.equal(probe.status, 200);
      assert.equal(probe.body, "");
      assert.equal(
        (await caller.account.plan()).capacity.outboundBytes,
        5000000000,
      );
      await fixtures.query(
        `UPDATE "UserAccounts" SET plan='Starter' WHERE "ownerId"=$1`,
        [ownerId],
      );
      assert.equal((await visit()).status, 200);
      assert.equal(
        (await caller.account.plan()).capacity.outboundBytes,
        5000000000 + Buffer.byteLength(accepted.body),
      );
    },
  );
  const removeHold = await quarantineBackend(target);
  assert.equal((await visit()).status, 404);
  await removeHold();
  for (const extra of [
    { host: "console.customer.test" },
    { "x-forwarded-host": "console.customer.test" },
    { "x-forwarded-proto": "https,http" },
    { "x-forwarded-port": "8080" },
    { forwarded: "host=console.customer.test" },
  ] as Record<string, string>[]) {
    assert.equal((await visit(extra)).status, 404);
  }
  activation.publicWorkloads = false;
  assert.equal((await visit()).status, 404);
  activation.publicWorkloads = true;
  for (const change of [
    { ownerId: "other" },
    { projectId: projectId + 1 },
    { serviceId: environmentId },
    { environmentId: serviceId },
    { port: 3000 },
  ]) {
    const saved = { ...target };
    Object.assign(target, change);
    assert.equal((await visit()).status, 404);
    Object.assign(target, saved);
  }
  await fixtures.query('UPDATE "Projects" SET "userId"=$1 WHERE id=$2', [
    "other",
    projectId,
  ]);
  assert.equal((await visit()).status, 404);
  await fixtures.query('UPDATE "Projects" SET "userId"=$1 WHERE id=$2', [
    ownerId,
    projectId,
  ]);
  await caller.project.deleteProject({ projectId });
  assert.equal((await visit()).status, 404);
  assert.deepEqual(traffic, [
    "/stock",
    "/health",
    "/health",
    "/stream",
    "/",
    "/stock",
  ]);
});

test("concurrent private grants converge and an old tab cannot undo revocation", async () => {
  const caller = owner("private-owner");
  const { id: projectId } = await caller.project.create({
    name: "Shop",
    services: [
      { kind: "job", name: "Reports" },
      { kind: "database", name: "Sales" },
    ],
  });
  const [project] = await caller.project.list();
  const job = project?.services.find((item) => item.kind === "job");
  assert.ok(job);
  const source = { projectId, serviceId: job.id };
  const read = () => caller.project.privateBindings(source);
  const { targets, environmentId } = await read();
  const [sales] = targets;
  assert.ok(sales);
  assert.equal(sales.port, 5432);
  const grant = {
    ...source,
    targetId: sales.id,
    environmentId,
    port: sales.port,
    version: 0,
    enabled: true,
  };
  await Promise.all([
    caller.project.changeBinding(grant),
    caller.project.changeBinding(grant),
  ]);
  assert.deepEqual((await read()).targets, [
    { ...sales, version: 1, enabled: true },
  ]);
  await using network = await isolatedNetwork(
    process.env.AUTH_TEST_DATABASE_URL!,
    { publicWorkloads: true },
    { ...source, environmentId, ownerId: "private-owner" },
    sales,
  );
  for (const address of ["10.231.0.7", "fd4e:4d54:1::7"]) {
    assert.equal((await network.send(address, 8080)).result, "denied");
    const database = await network.send(address, 5432);
    assert.equal(database.result, "Sales");
    database.client.destroy();
  }
  assert.equal((await network.send("10.231.0.2", 5432)).result, "denied");
  assert.equal((await network.send("fd4e:4d54:1::2", 5432)).result, "denied");
  await caller.project.changeBinding({ ...grant, version: 1, enabled: false });
  assert.equal((await network.send("10.231.0.7", 5432)).result, "denied");
  assert.deepEqual(network.accepted, ["stock", "stock"]);
  await assert.rejects(caller.project.changeBinding(grant), {
    code: "CONFLICT",
  });
  assert.deepEqual((await read()).targets, [
    { ...sales, version: 2, enabled: false },
  ]);
});

async function privateProject(ownerId: string) {
  const caller = owner(ownerId);
  const { id: projectId } = await caller.project.create({
    name: "Books",
    services: [
      { kind: "frontend", name: "Shop" },
      { kind: "backend", name: "Inventory" },
    ],
  });
  const [project] = await caller.project.list();
  const shop = project?.services.find((item) => item.kind === "frontend");
  assert.ok(shop);
  const source = { projectId, serviceId: shop.id };
  const read = () => caller.project.privateBindings(source);
  const {
    environmentId,
    targets: [target],
  } = await read();
  assert.ok(target);
  const scope = { ...source, ownerId, environmentId };
  const grant = {
    ...source,
    environmentId,
    targetId: target.id,
    version: 0,
    port: target.port,
    enabled: true,
  };
  return { caller, source, scope, grant, read, target };
}

test("a private binding authenticates both placed guests and closes on loss of node authority", async () => {
  await withdrawPeer("revoke");
});

test("draining a source closes its private streams before the first stop", async () => {
  await withdrawPeer("drain");
});

async function withdrawPeer(action: "drain" | "revoke") {
  const { caller, scope, grant, target } = await privateProject(
    "private-peer-" + action,
  );
  await caller.project.changeBinding(grant);
  async function place(serviceId: string, kind: "frontend" | "backend") {
    const node = testNode();
    const approval = {
      nodeId: crypto.randomUUID(),
      hostId: testNode().publicKey,
      ownerId: "network-operator",
      challenge: crypto.randomUUID(),
      action: "enroll",
    };
    await fixtures.query(
      `INSERT INTO "WorkloadNodes"
        (id,"ownerId",name,"hostId","publicKey","bundleDigest",revision,action,challenge,
         "startedAt","finishedAt","enrolledAt",receipt)
       VALUES ($1,$2,'Private',$3,$4,repeat('3',64),1,'enroll',$5,now(),now(),now(),$6)`,
      [
        approval.nodeId,
        approval.ownerId,
        approval.hostId,
        node.publicKey,
        approval.challenge,
        node.sign(approval),
      ],
    );
    const peer = {
      serviceId,
      nodeId: approval.nodeId,
      executionId: crypto.randomUUID(),
      bootId: crypto.randomUUID(),
      generation: 1,
    };
    const run = {
      ...peer,
      issuedNodeId: approval.nodeId,
      state: "running",
      stage: "ready",
      production: "serving",
      pending: false,
      heartbeatAt: Date.now(),
      leaseExpiresAt: Date.now() + 60000,
      expiresAt: Date.now() + 60000,
    };
    await fixtures.query(
      `INSERT INTO "ResourceStarts"
        ("ownerId","requestId","projectId","environmentId","serviceId",workload, hardware,
        state,deadline,plan,"nodeId","nodeRevision",allocation,execution,release)
       VALUES ($1,$2,$3,$4,$5,$6,'{}','recovery',now(),'Free',$7,1,'{}',$8,$9)`,
      [
        scope.ownerId,
        crypto.randomUUID(),
        scope.projectId,
        scope.environmentId,
        serviceId,
        kind,
        peer.nodeId,
        run,
        {
          port: kind === "backend" ? 8080 : 3000,
          image: "sha256:" + "7".repeat(64),
        },
      ],
    );
    return peer;
  }
  const source = await place(scope.serviceId, "frontend");
  const backend = await place(target.id, "backend");
  await using network = await privateNodeNetwork(
    process.env.AUTH_TEST_DATABASE_URL!,
    scope,
    source,
    backend,
  );
  network.wrong.source = true;
  assert.equal((await network.send()).result, "denied");
  network.wrong.source = false;
  network.wrong.target = true;
  assert.equal((await network.send()).result, "denied");
  network.wrong.target = false;
  backend.generation++;
  assert.equal((await network.send()).result, "denied");
  backend.generation--;
  const { result, client } = await network.send();
  assert.equal(result, "ok");
  await owner("network-operator", ["admin"], true).admin.manageNode({
    id: action === "revoke" ? backend.nodeId : source.nodeId,
    revision: 1,
    action,
  });
  await once(client, "close", { signal: AbortSignal.timeout(3000) });
  assert.equal((await network.send()).result, "denied");
  assert.deepEqual(network.accepted, ["stock"]);
}

test("a private connection loses verification when dual-stack readiness fails", async () => {
  const { caller, scope, grant, read, target } =
    await privateProject("private-network");
  await caller.project.changeBinding(grant);
  await using network = await isolatedNetwork(
    process.env.AUTH_TEST_DATABASE_URL!,
    { publicWorkloads: true },
    scope,
    target,
  );
  const opened = await network.send("fd4e:4d54:1::7");
  assert.equal(opened.result, "Inventory");
  assert.ok((await read()).targets[0]?.verifiedAt);
  opened.client.destroy();
  network.health.ipv6 = false;
  assert.equal((await network.send("10.231.0.7")).result, "denied");
  assert.deepEqual(network.accepted, ["stock"]);
  assert.deepEqual((await read()).targets, [
    { ...target, version: 1, enabled: true, verifiedAt: null },
  ]);
});

test("a denied connection cannot appear verified after the policy store recovers", async () => {
  const { caller, scope, grant, target, read } = await privateProject(
    "private-delayed-observation",
  );
  await caller.project.changeBinding(grant);
  await using network = await isolatedNetwork(
    process.env.AUTH_TEST_DATABASE_URL!,
    { publicWorkloads: true },
    scope,
    target,
  );

  // Reads still succeed, but the final authority check cannot record a result.
  const lock = `SELECT 1 FROM "ServiceBindings"
    WHERE "sourceId" = $1 AND "targetId" = $2 FOR UPDATE`;
  const ids = [scope.serviceId, target.id];
  await fixtures.query("BEGIN");
  try {
    await fixtures.query(lock, ids);
    assert.equal((await network.send("10.231.0.7")).result, "denied");
  } finally {
    await fixtures.query("ROLLBACK");
  }
  // Wait for any earlier writer before asking the public API for the result.
  await fixtures.query(lock, ids);
  assert.deepEqual(network.accepted, []);
  assert.equal((await read()).targets[0]?.verifiedAt, null);
  assert.equal((await network.send("10.231.0.7")).result, "Inventory");
  assert.ok((await read()).targets[0]?.verifiedAt);
});

test("uncertain termination closes private streams and blocks new connections", async () => {
  const { caller, scope, grant, target } =
    await privateProject("private-recovery");
  await caller.project.changeBinding(grant);
  await using network = await isolatedNetwork(
    process.env.AUTH_TEST_DATABASE_URL!,
    { publicWorkloads: true },
    scope,
    target,
  );
  const { client, result } = await network.send("10.231.0.7");
  assert.equal(result, "Inventory");
  try {
    const removeHold = await quarantineBackend({
      ...scope,
      serviceId: target.id,
    });
    await once(client, "close", { signal: AbortSignal.timeout(3000) });
    assert.equal((await network.send("fd4e:4d54:1::7")).result, "denied");
    assert.deepEqual(network.accepted, ["stock"]);
    await removeHold();
  } finally {
    client.destroy();
  }
});

test("private grants cannot outlive infrastructure authority", async () => {
  const { caller, scope, grant, target } =
    await privateProject("private-lifetime");
  await caller.project.changeBinding(grant);
  const admission = { publicWorkloads: false };
  await using network = await isolatedNetwork(
    process.env.AUTH_TEST_DATABASE_URL!,
    admission,
    scope,
    target,
  );
  const send = () => network.send("10.231.0.7");
  assert.equal((await send()).result, "denied");
  admission.publicWorkloads = true;
  const { client, result } = await send();
  assert.equal(result, "Inventory");
  const closed = once(client, "close", { signal: AbortSignal.timeout(3000) });
  admission.publicWorkloads = false;
  await closed;
  assert.equal((await send()).result, "denied");
  assert.deepEqual(network.accepted, ["stock"]);
});

test("private streams close across a quick regrant and a stalled policy store", async () => {
  const { caller, scope, grant, target, read } =
    await privateProject("private-regrant");
  await caller.project.changeBinding(grant);
  await using network = await isolatedNetwork(
    process.env.AUTH_TEST_DATABASE_URL!,
    { publicWorkloads: true },
    scope,
    target,
  );
  const first = await network.send("10.231.0.7");
  assert.equal(first.result, "Inventory");
  const disconnected = once(first.client, "close", {
    signal: AbortSignal.timeout(4000),
  });
  await caller.project.changeBinding({ ...grant, version: 1, enabled: false });
  await caller.project.changeBinding({ ...grant, version: 2 });
  await disconnected;
  assert.equal((await read()).targets[0]?.verifiedAt, null);
  const next = await network.send("fd4e:4d54:1::7");
  assert.equal(next.result, "Inventory");

  // Pause access to the disposable policy store without killing the client.
  await fixtures.query("BEGIN");
  try {
    await fixtures.query(
      'LOCK TABLE "ServiceBindings" IN ACCESS EXCLUSIVE MODE',
    );
    await once(next.client, "close", { signal: AbortSignal.timeout(4000) });
    assert.equal((await network.send("10.231.0.7")).result, "denied");
  } finally {
    await fixtures.query("ROLLBACK");
  }
  assert.deepEqual(network.accepted, ["stock", "stock"]);
});

test("private access checks current ownership, both services and production on every use", async () => {
  const { caller, source, grant, scope, target, read } =
    await privateProject("private-access");
  const other = owner("private-other");
  const unavailable = { code: "NOT_FOUND" };
  await assert.rejects(other.project.privateBindings(source), unavailable);
  await assert.rejects(other.project.changeBinding(grant), unavailable);
  for (const input of [
    { environmentId: crypto.randomUUID() },
    { targetId: source.serviceId },
    { serviceId: target.id },
    { port: 5432 as const },
  ]) {
    await assert.rejects(
      caller.project.changeBinding({ ...grant, ...input }),
      unavailable,
    );
  }
  const invalidFields: Record<string, unknown>[] = [
    { ownerId: scope.ownerId },
    { host: "127.0.0.1" },
    { address: "fd4e:4d54:1::7" },
    { cidr: "10.0.0.0/8" },
    { rules: ["allow"] },
    { port: 22 },
    { verifiedAt: new Date() },
  ];
  for (const overrides of invalidFields) {
    const forged = { ...grant, ...overrides };
    await assert.rejects(caller.project.changeBinding(forged), {
      code: "BAD_REQUEST",
    });
  }
  assert.deepEqual((await read()).targets, [target]);
  await caller.project.changeBinding(grant);
  await using network = await isolatedNetwork(
    process.env.AUTH_TEST_DATABASE_URL!,
    { publicWorkloads: true },
    scope,
    target,
  );
  const open = async () => {
    const connection = await network.send("10.231.0.7");
    assert.equal(connection.result, "Inventory");
    return connection.client;
  };
  const client = await open();
  assert.equal((await caller.account.plan()).capacity.outboundBytes, 0);
  const closed = once(client, "close", { signal: AbortSignal.timeout(3000) });
  await fixtures.query(
    `UPDATE "ProjectServices" SET "createdBy" = 'private-other' WHERE id = $1`,
    [target.id],
  );
  await closed;
  assert.deepEqual((await read()).targets, []);
  await assert.rejects(caller.project.changeBinding(grant), unavailable);
  assert.equal((await network.send("fd4e:4d54:1::7")).result, "denied");
  await fixtures.query(
    `UPDATE "ProjectServices" SET "createdBy" = $1 WHERE id = $2`,
    [scope.ownerId, target.id],
  );
  await fixtures.query(
    `UPDATE "Projects" SET "userId" = 'private-other' WHERE id = $1`,
    [source.projectId],
  );
  await assert.rejects(read(), unavailable);
  await assert.rejects(other.project.privateBindings(source), unavailable);
  assert.equal((await network.send("10.231.0.7")).result, "denied");
  await fixtures.query(`UPDATE "Projects" SET "userId" = $1 WHERE id = $2`, [
    scope.ownerId,
    source.projectId,
  ]);
  const active = await open();
  const retired = once(active, "close", { signal: AbortSignal.timeout(3000) });
  await caller.project.deleteProject({ projectId: source.projectId });
  await retired;
  await assert.rejects(read(), unavailable);
  await assert.rejects(caller.project.changeBinding(grant), unavailable);
  assert.equal((await network.send("10.231.0.7")).result, "denied");
});

test("hardware access requires current ownership, an active project and a verified size", async () => {
  const current = owner("hardware-owner");
  const other = owner("hardware-other");
  const { id } = await current.project.create({
    name: "Shop",
    services: [{ kind: "frontend", name: "Storefront" }],
  });
  const [project] = await current.project.list();
  const service = project?.services[0];
  assert.ok(service);
  const target = { projectId: id, serviceId: service.id };
  const input = {
    ...target,
    catalogVersion: "2026-11-07.3",
    profileId: "free-256",
    storageBytes: 256_000_000,
  };
  assert.deepEqual(await current.project.hardware(target), {
    selection: null,
    pausedOn: null,
    choices: [],
  });
  await assert.rejects(current.project.saveHardware(input), {
    code: "BAD_REQUEST",
  });
  const forged = { ...input, cpuMillicores: 500, milliCu: 0 };
  const requestId = crypto.randomUUID();
  await assert.rejects(current.project.requestStart({ ...input, requestId }), {
    code: "FORBIDDEN",
  });
  await assert.rejects(current.project.requestStart({ ...forged, requestId }), {
    code: "BAD_REQUEST",
  });
  await assert.rejects(other.project.cancelStart({ ...target, requestId }), {
    code: "NOT_FOUND",
  });
  assert.equal(await current.project.startStatus(target), null);
  await assert.rejects(current.project.saveHardware(forged), {
    code: "BAD_REQUEST",
  });
  await assert.rejects(current.project.saveHardware({ ...input, hook: true }), {
    code: "NOT_FOUND",
  });
  await assert.rejects(other.project.hardware(target), { code: "NOT_FOUND" });
  await assert.rejects(other.project.saveHardware(input), {
    code: "NOT_FOUND",
  });
  const unrelated = await current.project.create({
    name: "Second",
    services: [],
  });
  await assert.rejects(
    current.project.saveHardware({ ...input, projectId: unrelated.id }),
    { code: "NOT_FOUND" },
  );
  await fixtures.query(
    `UPDATE "Projects" SET "userId" = 'hardware-other' WHERE id = $1`,
    [id],
  );
  for (const caller of [current, other]) {
    await assert.rejects(caller.project.hardware(target), {
      code: "NOT_FOUND",
    });
    await assert.rejects(caller.project.saveHardware(input), {
      code: "NOT_FOUND",
    });
  }
  await fixtures.query(
    `UPDATE "Projects" SET "userId" = 'hardware-owner' WHERE id = $1`,
    [id],
  );
  await current.project.deleteProject({ projectId: id });
  await assert.rejects(current.project.hardware(target), { code: "NOT_FOUND" });
  await assert.rejects(current.project.saveHardware(input), {
    code: "NOT_FOUND",
  });
});

test("concurrent hardware saves in different projects fit two Free volumes and preserve the grant", async () => {
  const { saveHardware, serviceHardware, RuntimeEvidence } =
    await import("../src/services/service-hardware");
  const { fixtureEvidence } = await import("../test/hardware-evidence");
  const ownerId = "volume-owner";
  const caller = owner(ownerId);
  const before = await caller.account.plan();

  async function effects() {
    const { rows } = await fixtures.query(
      `SELECT g.*,
        (SELECT count(*) FROM "Deployments" WHERE "userId" = $1) AS deployments,
        (SELECT count(*) FROM "DeploymentDispatches" WHERE "userId" = $1) AS dispatches
       FROM "MonthlyComputeGrants" g WHERE "ownerId" = $1`,
      [ownerId],
    );
    return rows;
  }

  const initial = await effects();
  assert.equal(initial.length, 1);

  for (const name of ["North", "West", "South"]) {
    await caller.project.create({
      name,
      services: [{ kind: "database", name: "Sales" }],
    });
  }
  const projects = await caller.project.list();
  const selections = projects.map((project) => {
    const [db] = project.services;
    assert.ok(db);
    return {
      projectId: project.id,
      serviceId: db.id,
      catalogVersion: "2026-11-07.3",
      profileId: "pg-0.25",
      storageBytes: 1_000_000_000,
    };
  });
  const withEvidence = Effect.provideService(
    RuntimeEvidence,
    fixtureEvidence(),
  );
  const results = await Promise.allSettled(
    selections.map((input) =>
      Effect.runPromise(saveHardware(ownerId, input).pipe(withEvidence)),
    ),
  );
  assert.equal(results.filter((item) => item.status === "fulfilled").length, 2);
  for (const [index, input] of selections.entries()) {
    const saved = await Effect.runPromise(
      serviceHardware(ownerId, input).pipe(withEvidence),
    );
    const result = results[index];
    if (result?.status === "rejected") {
      assert.equal(result.reason._tag, "StorageLimit");
      assert.equal(saved.selection, null);
    } else {
      assert.equal(saved.selection?.milliCu, 250);
      assert.equal(saved.selection?.storageBytes, 1_000_000_000);
      await Effect.runPromise(saveHardware(ownerId, input).pipe(withEvidence));
    }
  }

  // Stopped tasks have neither an active CU reservation nor allocated scratch.
  // Together their settings exceed both simultaneous limits on Free.
  const [first] = projects;
  assert.ok(first);
  await fixtures.query(
    `INSERT INTO "ProjectServices" ("projectId", kind, name, "createdBy", "createdAt")
     SELECT $1, 'job', 'Job ' || n, $2, now() - interval '1 week'
     FROM generate_series(1, 12) AS n`,
    [first.id, ownerId],
  );
  const reloaded = (await caller.project.list()).find(
    (project) => project.id === first.id,
  );
  assert.ok(reloaded);
  const jobs = reloaded.services.filter((service) => service.kind === "job");
  assert.equal(jobs.length, 12);
  for (const job of jobs) {
    await Effect.runPromise(
      saveHardware(ownerId, {
        projectId: first.id,
        serviceId: job.id,
        catalogVersion: "2026-11-07.3",
        profileId: "free-256",
        storageBytes: 256_000_000,
      }).pipe(withEvidence),
    );
  }

  assert.deepEqual(await effects(), initial);
  // The console has no runtime evidence. All fourteen choices require
  // verification, but only the two persistent disks consume capacity.
  const { hardware, capacity, ...current } = await caller.account.plan();
  assert.equal(hardware.unavailable.length, 14);
  assert.ok(hardware.unavailable.every((item) => item.entitled));
  assert.deepEqual(capacity, {
    ...before.capacity,
    persistentBytes: 2_000_000_000,
  });
  assert.deepEqual(current.usage, before.usage);
  assert.deepEqual(current.balance, before.balance);
  assert.equal(current.includedCuHours, before.includedCuHours);
  assert.equal(current.resetsAt, before.resetsAt);

  const { accountPlan } = await import("../src/services/account");
  const verified = await Effect.runPromise(
    accountPlan(ownerId).pipe(withEvidence),
  );
  assert.deepEqual(verified.hardware.unavailable, []);
  assert.deepEqual(verified.capacity, capacity);
});

test("the persisted plan sets current limits without replacing a recorded grant", async () => {
  const id = "recorded-plan-owner";
  const caller = owner(id);
  await caller.account.plan();
  await fixtures.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs" = 135000000000,
       "catalogVersion" = 'prior-version' WHERE "ownerId" = $1`,
    [id],
  );
  await fixtures.query(
    `UPDATE "UserAccounts" SET plan = 'Starter' WHERE "ownerId" = $1`,
    [id],
  );
  const plan = await caller.account.plan();
  assert.equal(plan.plan, "Starter");
  assert.equal(plan.includedCuHours, 200);
  assert.equal(plan.usedCuHours, 37.5);
  assert.equal(plan.limits.maxActiveCu, 24);
  assert.equal(plan.limits.maxPersistentDataBytes, 12_000_000_000);
  assert.equal(plan.limits.monthlyPublicEgressBytes, 100_000_000_000);
  assert.equal(plan.limits.serviceCreationsPerHour, 30);
  const { rows } = await fixtures.query(
    `SELECT "catalogVersion" FROM "MonthlyComputeGrants" WHERE "ownerId" = $1`,
    [id],
  );
  assert.deepEqual(rows, [{ catalogVersion: "prior-version" }]);
});

test("concurrent management callers share the owner window and an upgrade preserves prior usage", async () => {
  const id = "management-window";
  const clients = [owner(id), owner(id)];
  const read = (i: number) => clients[i % 2]!.project.list();
  for (let i = 0; i < 11; i++) {
    await Promise.all(Array.from({ length: 10 }, (_, n) => read(n)));
  }
  const race = await Promise.allSettled(
    Array.from({ length: 16 }, (_, n) => read(n)),
  );
  assert.equal(
    race.filter((result) => result.status === "fulfilled").length,
    10,
  );
  for (const result of race) {
    if (result.status === "rejected")
      assert.equal(result.reason.code, "TOO_MANY_REQUESTS");
  }
  await assert.rejects(clients[0]!.account.plan(), {
    code: "TOO_MANY_REQUESTS",
  });
  assert.deepEqual(await owner("another-management-owner").project.list(), []);
  await fixtures.query(
    'UPDATE "UserAccounts" SET plan=\'Starter\' WHERE "ownerId"=$1',
    [id],
  );
  assert.deepEqual(await read(0), []);
  await fixtures.query(
    'UPDATE "UserAccounts" SET plan=\'Free\' WHERE "ownerId"=$1',
    [id],
  );
  await assert.rejects(read(1), { code: "TOO_MANY_REQUESTS" });
});

test("simultaneous account reads grant Free compute once and preserve usage", async () => {
  const userId = "monthly-grant-owner";
  const caller = owner(userId);

  async function readInParallel(expectedUsage: number) {
    const requests = Array.from({ length: 32 }, () => caller.account.plan());
    const plans = await Promise.all(requests);
    for (const plan of plans) {
      assert.equal(plan.plan, "Free");
      assert.equal(plan.includedCuHours, 200);
      assert.equal(plan.usedCuHours, expectedUsage);
    }
  }

  await readInParallel(0);
  const usage = await fixtures.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs" = 135000000000
     WHERE "ownerId" = $1`,
    [userId],
  );
  assert.equal(usage.rowCount, 1);
  await readInParallel(37.5);
});

test("concurrent requests issue and rotate a service credential only once per generation", async () => {
  const { ClientCredentials, manageCredential } =
    await import("../src/services/service-credentials");
  const ownerId = "service-credential-owner";
  const {
    rows: [scope],
  } = await fixtures.query<{
    projectId: number;
    serviceId: number;
  }>(
    `WITH project AS (
       INSERT INTO "Projects" (name, "userId", "createdBy")
       VALUES ('Client access', $1, $1) RETURNING id
     )
     INSERT INTO "Apps" ("appName", "projectId", "gitProvider", "repoId", "createdBy")
     SELECT 'Reports', id, 'github', 54321, $1 FROM project
     RETURNING "projectId"::int, id AS "serviceId"`,
    [ownerId],
  );
  assert.ok(scope);

  const manage = (command: Parameters<typeof manageCredential>[2]) =>
    Effect.runPromise(
      manageCredential(scope, ownerId, command).pipe(
        Effect.provide(ClientCredentials.layer),
      ),
    );

  async function race(
    command: { action: "issue" } | { action: "rotate"; id: string },
  ) {
    const requests = Array.from({ length: 10 }, () => manage(command));
    const results = await Promise.all(requests);
    const conflicts = results.filter((result) => result.status === 409);
    assert.equal(conflicts.length, requests.length - 1);
    const winner = results.find((result) => result.status === 200);
    assert.ok(winner?.credential);
    return winner.credential.id;
  }

  const first = await race({ action: "issue" });
  const replacement = await race({ action: "rotate", id: first });
  assert.notEqual(first, replacement);
  const stale = await manage({ action: "revoke", id: first });
  assert.equal(stale.status, 409);

  const current = await manage({ action: "read" });
  assert.ok(current.status === 200 && current.credential);
  assert.equal(current.credential.id, replacement);
  assert.equal(current.credential.revokedAt, null);

  const admin = owner(ownerId, ["admin"]).admin;
  const history = await admin.audit({ category: "identity" });
  assert.deepEqual(
    history.items.map((item) => item.action),
    ["Client credential rotated", "Client credential issued"],
  );
  assert.equal(JSON.stringify(history).includes(replacement), false);
  await fixtures.query('UPDATE "Projects" SET "userId"=$1 WHERE id=$2', [
    "other",
    scope.projectId,
  ]);
  assert.deepEqual((await admin.audit({})).items, []);
  assert.deepEqual((await owner("other", ["admin"]).admin.audit({})).items, []);
});

test("foreign callback state cannot modify another owner's connection", async () => {
  const alice = owner("state-owner");
  const bob = owner("state-foreign");
  const state = new URL(
    (await alice.github.connectGithub()).url,
  ).searchParams.get("state");
  assert.ok(state);
  await assert.rejects(
    bob.github.verifyGithubInstall({
      installationId: "456",
      state,
      code: "valid-code",
    }),
    { code: "BAD_REQUEST" },
  );
  assert.deepEqual(await alice.github.getGithubConnected(), {
    connected: false,
  });
  assert.deepEqual(await bob.github.getGithubConnected(), { connected: false });
  await alice.github.verifyGithubInstall({
    installationId: "456",
    state,
    code: "valid-code",
  });
  assert.deepEqual(await alice.github.getGithubConnected(), {
    connected: true,
  });
});

test("malformed callback input cannot consume a valid connection attempt", async () => {
  const caller = owner("malformed-state");
  const state = new URL(
    (await caller.github.connectGithub()).url,
  ).searchParams.get("state");
  assert.ok(state);
  await assert.rejects(
    // @ts-expect-error Exercise a callback whose wire input omits state.
    caller.github.verifyGithubInstall({
      installationId: "456",
      code: "valid-code",
    }),
    { code: "BAD_REQUEST" },
  );
  for (const invalid of ["", "1", "a".repeat(63), "a".repeat(64) + "junk"]) {
    await assert.rejects(
      caller.github.verifyGithubInstall({
        installationId: "456",
        state: invalid,
        code: "valid-code",
      }),
      { code: "BAD_REQUEST" },
    );
  }
  for (const installationId of [
    "",
    "456junk",
    "1.5",
    "-1",
    "0",
    "9007199254740992",
  ]) {
    await assert.rejects(
      caller.github.verifyGithubInstall({
        installationId,
        state,
        code: "valid-code",
      }),
      { code: "BAD_REQUEST" },
    );
  }
  await assert.rejects(
    caller.github.verifyGithubInstall({
      installationId: "456",
      state,
      code: "",
    }),
    { code: "BAD_REQUEST" },
  );
  await caller.github.verifyGithubInstall({
    installationId: "456",
    state,
    code: "valid-code",
  });
  assert.deepEqual(await caller.github.getGithubConnected(), {
    connected: true,
  });
});

test("an inactive connection attempt cannot be completed", async () => {
  const caller = owner("inactive-attempt");
  const state = new URL(
    (await caller.github.connectGithub()).url,
  ).searchParams.get("state");
  assert.ok(state);
  await fixtures.query(
    `UPDATE "GithubAppInstallations" SET "resourceStatus" = 'inactive' WHERE "userId" = 'inactive-attempt'`,
  );
  await assert.rejects(
    caller.github.verifyGithubInstall({
      installationId: "456",
      state,
      code: "valid-code",
    }),
    { code: "BAD_REQUEST" },
  );
  assert.deepEqual(await caller.github.getGithubConnected(), {
    connected: false,
  });
});

test("GitHub access verification follows installation pagination", async () => {
  const caller = owner("paginated-access");
  const state = new URL(
    (await caller.github.connectGithub()).url,
  ).searchParams.get("state");
  assert.ok(state);
  await caller.github.verifyGithubInstall({
    installationId: "456",
    state,
    code: "paginated-code",
  });
  assert.deepEqual(await caller.github.getGithubConnected(), {
    connected: true,
  });
});

test("multiple accessible GitHub installations require an explicit verified choice", async () => {
  const caller = owner("select-github-installation");
  const start = await caller.github.authorizeGithub({});
  const state = new URL(start.url).searchParams.get("state")!;
  await assert.rejects(
    caller.github.authorizeGithub({ installationId: "456" }),
    { code: "BAD_REQUEST" },
  );
  await assert.rejects(
    owner("different-owner").github.authorizeGithub({
      installationId: "456",
      state,
    }),
    { code: "BAD_REQUEST" },
  );
  const result = await caller.github.verifyGithubInstall({
    state,
    code: "paginated-code",
  });
  assert.equal(result.app, null);
  assert.deepEqual(
    result.choices?.map((choice) => choice.id),
    [111, 456],
  );
  assert.deepEqual(await caller.github.getGithubConnected(), {
    connected: false,
  });
  const selected = await caller.github.authorizeGithub({
    installationId: "456",
    state,
  });
  const chosen = new URL(selected.url).searchParams.get("state")!;
  await assert.rejects(
    caller.github.verifyGithubInstall({
      state: chosen,
      installationId: "111",
      code: "paginated-code",
    }),
    { code: "FORBIDDEN" },
  );
  await assert.rejects(
    caller.github.verifyGithubInstall({ state, code: "valid-code" }),
    { code: "BAD_REQUEST" },
  );
  await caller.github.verifyGithubInstall({
    state: chosen,
    code: "paginated-code",
  });
  assert.deepEqual(await caller.github.getGithubConnected(), {
    connected: true,
  });
});

test("a foreign pagination link cannot authorize a GitHub installation", async () => {
  const caller = owner("foreign-page");
  const state = new URL(
    (await caller.github.connectGithub()).url,
  ).searchParams.get("state");
  assert.ok(state);
  await assert.rejects(
    caller.github.verifyGithubInstall({
      installationId: "456",
      state,
      code: "foreign-page",
    }),
    {
      code: "BAD_GATEWAY",
      message:
        "Unable to verify GitHub authorization. Start Connect Github again.",
    },
  );
  assert.deepEqual(await caller.github.getGithubConnected(), {
    connected: false,
  });
});

test("a GitHub callback cannot link an installation whose app differs from the authorized app", async () => {
  const caller = owner("changed-installation-app");
  const state = new URL(
    (await caller.github.connectGithub()).url,
  ).searchParams.get("state");
  assert.ok(state);
  installationAppId = 999;
  try {
    await assert.rejects(
      caller.github.verifyGithubInstall({
        installationId: "456",
        state,
        code: "valid-code",
      }),
      { code: "FORBIDDEN" },
    );
  } finally {
    installationAppId = 123;
  }
  assert.deepEqual(await caller.github.getGithubConnected(), {
    connected: false,
  });
  await caller.github.verifyGithubInstall({
    installationId: "456",
    state,
    code: "new-code",
  });
  assert.deepEqual(await caller.github.getGithubConnected(), {
    connected: true,
  });
});

test("a provider authorization failure cannot expose credentials or replace an existing connection", async () => {
  const caller = owner("provider-failure");
  const originalState = new URL(
    (await caller.github.connectGithub()).url,
  ).searchParams.get("state");
  assert.ok(originalState);
  await caller.github.verifyGithubInstall({
    installationId: "456",
    state: originalState,
    code: "valid-code",
  });
  const state = new URL(
    (await caller.github.connectGithub()).url,
  ).searchParams.get("state");
  assert.ok(state);
  await assert.rejects(
    caller.github.verifyGithubInstall({
      installationId: "456",
      state,
      code: "invalid-provider-code",
    }),
    {
      code: "BAD_GATEWAY",
      message:
        "Unable to verify GitHub authorization. Start Connect Github again.",
    },
  );
  assert.deepEqual(await caller.github.getGithubConnected(), {
    connected: true,
  });
});

test("an expired callback cannot connect the owner", async (t) => {
  const caller = owner("expired-state");
  const state = new URL(
    (await caller.github.connectGithub()).url,
  ).searchParams.get("state");
  assert.ok(state);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 16 * 60 * 1000 });
  await assert.rejects(
    caller.github.verifyGithubInstall({
      installationId: "456",
      state,
      code: "valid-code",
    }),
    { code: "BAD_REQUEST" },
  );
  assert.deepEqual(await caller.github.getGithubConnected(), {
    connected: false,
  });
});

test("concurrent callbacks consume a connection attempt only once", async () => {
  const caller = owner("concurrent-callback");
  const state = new URL(
    (await caller.github.connectGithub()).url,
  ).searchParams.get("state");
  assert.ok(state);
  const results = await Promise.allSettled([
    caller.github.verifyGithubInstall({
      installationId: "456",
      state,
      code: "code-one",
    }),
    caller.github.verifyGithubInstall({
      installationId: "456",
      state,
      code: "code-two",
    }),
  ]);
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    1,
  );
  assert.deepEqual(await caller.github.getGithubConnected(), {
    connected: true,
  });
});

test("app and project requests preserve a foreign owner's resources", async () => {
  const alice = owner("resource-owner");
  const bob = owner("resource-foreign");
  const project = (
    await fixtures.query<{ id: number }>(
      `INSERT INTO "Projects" (name, "userId", "createdBy") VALUES ('Private project', 'resource-owner', 'resource-owner') RETURNING id`,
    )
  ).rows[0];
  assert.ok(project);
  const app = (
    await fixtures.query<{ id: number }>(
      `INSERT INTO "Apps" ("appName", "projectId", "gitProvider", "repoId", "createdBy") VALUES ('Private app', $1, 'github', 12345, 'resource-owner') RETURNING id`,
      [project.id],
    )
  ).rows[0];
  assert.ok(app);
  assert.deepEqual(await bob.project.list(), []);
  await assert.rejects(bob.app.get({ appId: app.id }), { code: "NOT_FOUND" });
  await assert.rejects(bob.app.delete({ appId: app.id }), {
    code: "NOT_FOUND",
  });
  await assert.rejects(bob.app.redeploy({ appId: app.id }), {
    code: "NOT_FOUND",
  });
  await assert.rejects(
    bob.app.addEnvVar({ appId: app.id, key: "PRIVATE", value: "fixture" }),
    { code: "NOT_FOUND" },
  );
  await assert.rejects(bob.project.deleteProject({ projectId: project.id }), {
    code: "NOT_FOUND",
  });
  assert.equal((await alice.app.get({ appId: app.id })).appName, "Private app");
  assert.equal((await alice.project.list())[0]?.name, "Private project");
});

test("provisioning policy needs the verified pool operator and a current revision", async () => {
  const id = crypto.randomUUID();
  await fixtures.query(
    `INSERT INTO "ProvisioningPools" (id, "operatorId", name, "costPaise")
     VALUES ($1, 'pool-owner', 'West', 1250)`,
    [id],
  );
  const operator = () => owner("pool-owner", ["admin"], true).admin;
  const other = owner("other-operator", ["admin"], true).admin;
  const edit = {
    id,
    revision: 0,
    enabled: true,
    maxNodes: 4,
    budgetPaise: 5000,
    costApproved: true,
  };
  assert.deepEqual(await other.provisioningPools(), []);
  await assert.rejects(owner("pool-owner").admin.provisioningPools(), {
    code: "FORBIDDEN",
  });
  await assert.rejects(owner("pool-owner").admin.savePool(edit), {
    code: "FORBIDDEN",
  });
  await assert.rejects(owner("pool-owner", ["admin"]).admin.savePool(edit), {
    code: "PRECONDITION_REQUIRED",
  });
  await assert.rejects(other.savePool(edit), { code: "PRECONDITION_FAILED" });
  for (const change of [
    { costPaise: 0 },
    { hostId: crypto.randomUUID() },
    { maxNodes: 5 },
    { maxNodes: 0 },
    { budgetPaise: -1 },
    { budgetPaise: 12.5 },
  ]) {
    await assert.rejects(operator().savePool({ ...edit, ...change }), {
      code: "BAD_REQUEST",
    });
  }
  const [initial] = await operator().provisioningPools();
  assert.equal(initial?.enabled, false);
  assert.equal(initial?.maxNodes, 4);
  assert.equal(initial?.budgetPaise, 0);
  assert.equal(initial?.costApproved, false);
  const results = await Promise.allSettled([
    operator().savePool(edit),
    operator().savePool(edit),
  ]);
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    1,
  );
  await assert.rejects(operator().savePool({ ...edit, enabled: false }), {
    code: "PRECONDITION_FAILED",
  });
  const [saved] = await operator().provisioningPools();
  assert.equal(saved?.revision, 1);
  assert.equal(saved?.enabled, true);
  assert.equal(saved?.costPaise, 1250);
  assert.equal(saved?.budgetPaise, 5000);

  const filter = { category: "policy" } as const;
  await assert.rejects(owner("pool-owner").admin.audit(filter), {
    code: "FORBIDDEN",
  });
  const history = await operator().audit(filter);
  assert.deepEqual(
    history.items.map(({ actor, action, resourceId }) => ({
      actor,
      action,
      resourceId,
    })),
    [{ actor: "Operator", action: "Provisioning enabled", resourceId: id }],
  );
  assert.deepEqual((await other.audit(filter)).items, []);
});

test("worker retirement requires a recently verified administrator and refuses browser-supplied evidence", async () => {
  const operator = owner("pool-owner", ["admin"], true).admin;
  for (const action of ["retire", "check", "release", "reconcile"] as const) {
    const selection = {
      id: crypto.randomUUID(),
      revision: 1,
      nodeRevision: 2,
      attempt: 0,
      action,
    };
    await assert.rejects(owner("pool-owner").admin.retireWorker(selection), {
      code: "FORBIDDEN",
    });
    await assert.rejects(
      owner("pool-owner", ["admin"]).admin.retireWorker(selection),
      { code: "PRECONDITION_REQUIRED" },
    );
    for (const extra of [
      { stage: "released" },
      { sanitized: true },
      { nodeId: crypto.randomUUID() },
      { endpoint: "http://127.0.0.1:1" },
      { costPaise: 0 },
      { attempt: -1 },
    ]) {
      await assert.rejects(operator.retireWorker({ ...selection, ...extra }), {
        code: "BAD_REQUEST",
      });
    }
  }
});

test("existing host and MAAS operations require recent operator verification and reject infrastructure inputs", async () => {
  const input = {
    id: crypto.randomUUID(),
    revision: 1,
    attempt: 0,
  };
  const operator = owner("pool-owner", ["admin"], true).admin;
  for (const action of ["add", "provision", "check-maas"] as const) {
    const selection = { ...input, action };
    await assert.rejects(
      owner("pool-owner").admin.manageExistingHost(selection),
      {
        code: "FORBIDDEN",
      },
    );
    await assert.rejects(
      owner("pool-owner", ["admin"]).admin.manageExistingHost(selection),
      { code: "PRECONDITION_REQUIRED" },
    );
    for (const change of [
      { hostId: "1".repeat(64) },
      { maasSystemId: "node01" },
      { maasControllerId: "other1" },
      { bmcAddress: "10.0.0.1" },
      { costPaise: 0 },
      { maasStage: "deployed" },
      { endpoint: "http://127.0.0.1:1" },
      { template: "existing-linux-v1" },
      { script: "unapproved" },
      { path: "/tmp" },
      { attempt: -1 },
      { revision: 1.5 },
    ]) {
      await assert.rejects(
        operator.manageExistingHost({ ...selection, ...change }),
        {
          code: "BAD_REQUEST",
        },
      );
    }
  }
});

test("one operator can consume an approved bootstrap once across concurrent requests and restart", async () => {
  const id = crypto.randomUUID();
  const operator = () => owner("node-owner", ["admin"], true).admin;
  const enroll = { id, revision: 0, action: "enroll" as const };
  await fixtures.query(
    `INSERT INTO "WorkloadNodes" (id, "ownerId",name,"hostId","publicKey","bundleDigest")
    VALUES($1,'node-owner','Private',repeat('a',64),$2,repeat('3',64))`,
    [id, workload.publicKey],
  );
  await assert.rejects(owner("node-owner").admin.nodes(), {
    code: "FORBIDDEN",
  });
  await assert.rejects(
    owner("node-owner", ["admin"]).admin.manageNode(enroll),
    { code: "PRECONDITION_REQUIRED" },
  );
  const other = owner("foreign", ["admin"], true).admin;
  assert.deepEqual(await other.nodes(), []);
  await assert.rejects(other.manageNode(enroll), {
    code: "PRECONDITION_FAILED",
  });
  await assert.rejects(
    operator().manageNode({
      ...enroll,
      ownerId: "node-owner",
    } as typeof enroll),
    { code: "BAD_REQUEST" },
  );
  const results = await Promise.allSettled([
    operator().manageNode(enroll),
    operator().manageNode(enroll),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  await promisify(execFile)(
    process.execPath,
    [
      "--import",
      "./tests/server-only.mjs",
      "--import",
      "tsx",
      "tests/fixtures/replay-enrollment.mjs",
      id,
    ],
    { timeout: 30000, windowsHide: true },
  );
  await assert.rejects(
    fixtures.query(
      `UPDATE "WorkloadNodes" SET "ownerId"='foreign' WHERE id=$1`,
      [id],
    ),
    /immutable/,
  );
  assert.deepEqual(await other.nodes(), []);
  const [current] = await operator().nodes();
  assert.equal(current?.capacity?.cpuMillicores, 6400);
});

test("a node co-admin can check one machine without becoming its owner", async (t) => {
  const node = testNode();
  const id = crypto.randomUUID();
  const primary = "node-primary";
  const secondary = "node-secondary";
  listener = node;
  t.after(() => {
    listener = workload;
    preflightReply = undefined;
  });
  await fixtures.query(
    `INSERT INTO "WorkloadNodes" (id,"ownerId",name,"hostId","publicKey","bundleDigest")
     VALUES($1,$2,'One',repeat('1',64),$3,repeat('3',64)),
           (gen_random_uuid(),$2,'Two',repeat('2',64),$4,repeat('3',64))`,
    [id, primary, node.publicKey, testNode().publicKey],
  );
  await fixtures.query(
    'INSERT INTO "WorkloadNodeAdmins" ("nodeId","userId") VALUES($1,$2)',
    [id, secondary],
  );
  const admin = owner(secondary, ["nodes:manage"], true).admin;
  const original = owner(primary, ["nodes:manage"], true).admin;
  const selected = { id, revision: 0, action: "enroll" as const };
  assert.equal((await original.nodes()).length, 2);
  assert.deepEqual(
    (await admin.nodes()).map((item) => item.id),
    [id],
  );
  assert.equal((await admin.nodes())[0]?.canRevoke, false);
  assert.equal((await original.nodes())[0]?.canRevoke, true);
  await assert.rejects(admin.targets(), { code: "FORBIDDEN" });
  assert.deepEqual(
    await owner("unassigned", ["nodes:manage"], true).admin.nodes(),
    [],
  );
  await assert.rejects(owner(secondary).admin.nodes(), { code: "FORBIDDEN" });
  await assert.rejects(
    owner(secondary, ["nodes:manage"]).admin.manageNode(selected),
    {
      code: "PRECONDITION_REQUIRED",
    },
  );
  let signedRequest: unknown;
  preflightReply = async (input) => {
    signedRequest = input;
    return node.sign(input);
  };
  await admin.manageNode(selected);
  assert.equal((signedRequest as { ownerId: string }).ownerId, primary);
  assert.ok((await admin.nodes())[0]?.capacity);
  await assert.rejects(
    admin.manageNode({ id, revision: 1, action: "revoke" }),
    {
      code: "PRECONDITION_FAILED",
    },
  );
  await admin.manageNode({ id, revision: 1, action: "drain" });
  await fixtures.query('DELETE FROM "WorkloadNodeAdmins" WHERE "nodeId"=$1', [
    id,
  ]);
  assert.deepEqual(await admin.nodes(), []);
  await assert.rejects(
    admin.manageNode({ id, revision: 2, action: "resume" }),
    {
      code: "PRECONDITION_FAILED",
    },
  );
  await original.manageNode({ id, revision: 2, action: "resume" });
});

test("only complete current preflight evidence for the approved stack advertises capacity", async (t) => {
  const id = crypto.randomUUID();
  const node = testNode();
  listener = node;
  t.after(() => {
    listener = workload;
  });
  await fixtures.query(
    `INSERT INTO "WorkloadNodes" (id,"ownerId", name,"hostId","publicKey","bundleDigest")
    VALUES($1,'evidence-owner','East',repeat('c',64),$2,repeat('3',64))`,
    [id, node.publicKey],
  );
  const operator = owner("evidence-owner", ["admin"], true).admin;
  const read = async () => (await operator.nodes())[0]!;
  t.after(() => {
    preflightReply = undefined;
  });
  let previous: unknown;
  preflightReply = async (input) => (previous = node.sign(input));
  await operator.manageNode({ id, revision: 0, action: "enroll" });
  assert.ok((await read()).capacity);
  // Advance the age of this isolated observation without waiting on a wall clock.
  await fixtures.query(
    `UPDATE "WorkloadNodes" SET "startedAt"=now()-interval '3 minutes', "finishedAt"=now()-interval '3 minutes' WHERE id=$1`,
    [id],
  );
  assert.equal((await read()).capacity, null);
  const recheck = async () => {
    await operator.manageNode({
      id,
      revision: (await read()).revision,
      action: "check",
    });
    return (await read()).capacity;
  };
  preflightReply = async () => previous;
  assert.equal(await recheck(), null);
  preflightReply = async (input) => node.sign(input);
  const baseline = { ...node.evidence };
  for (const change of [
    { ubuntu: "24.04" },
    { kernel: "7.0.1" },
    { architecture: "arm64" },
    { cgroupV2: false },
    { kvm: false },
    { runtime: false },
    { stack: "runc" },
    { bundleDigest: "7".repeat(64) },
    { network: false },
    { storage: false },
    { diskAvailableBytes: undefined },
    { memoryAvailableBytes: 21_000_000_000 },
    { diskAvailableBytes: 9_000_000_000 },
    { cpuMillicores: 1000 },
  ]) {
    Object.assign(node.evidence, baseline, change);
    assert.equal(await recheck(), null);
  }
  Object.assign(node.evidence, baseline);
  assert.ok(await recheck());
  preflightReply = async () => ({ untrusted: "incomplete" });
  assert.equal(await recheck(), null);
});

test("revocation fences a delayed preflight and removes capacity before its reply", async (t) => {
  const id = crypto.randomUUID();
  const node = testNode();
  listener = node;
  t.after(() => {
    listener = workload;
  });
  await fixtures.query(
    `INSERT INTO "WorkloadNodes" (id,"ownerId", name,"hostId","publicKey","bundleDigest")
    VALUES($1,'revoke-owner','West',repeat('b',64),$2,repeat('3',64))`,
    [id, node.publicKey],
  );
  const operator = () => owner("revoke-owner", ["admin"], true).admin;
  const read = async () => (await operator().nodes())[0]!;
  let entered!: () => void;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  t.after(() => {
    release();
    preflightReply = undefined;
  });
  preflightReply = async (input) => node.sign(input);
  await operator().manageNode({ id, revision: 0, action: "enroll" });
  assert.ok((await read()).capacity);
  preflightReply = async (input) => {
    entered();
    await delayed;
    return node.sign(input);
  };
  const check = operator().manageNode({ id, revision: 1, action: "check" });
  await Promise.race([waiting, check]);
  const pending = await read();
  assert.equal(pending.capacity, null);
  await operator().manageNode({
    id,
    revision: pending.revision,
    action: "revoke",
  });
  release();
  await assert.rejects(check, { code: "PRECONDITION_FAILED" });
  const revoked = await read();
  assert.equal(revoked.status, "Revoked");
  assert.equal(revoked.capacity, null);
  const history = await operator().audit({ category: "identity" });
  assert.deepEqual(
    history.items.map((item) => [item.action, item.actor]),
    [
      ["Node identity revoked", "Operator"],
      ["Node enrolled", "Operator"],
    ],
  );
  assert.equal(JSON.stringify(history).includes(node.publicKey), false);
  assert.deepEqual(
    (await owner("foreign-node", ["admin"]).admin.audit({})).items,
    [],
  );
  for (const action of ["enroll", "check"] as const) {
    await assert.rejects(
      operator().manageNode({ id, revision: revoked.revision, action }),
      { code: "PRECONDITION_FAILED" },
    );
  }
});

test("only verified operators can control a runtime", async () => {
  const ordinary = owner("ordinary-owner");
  const requestsBefore = hostRequests.length;
  const input = {
    targetId: "977aec51-b5bb-4189-8efa-65e26f128c41",
    runtimeId: "a".repeat(64),
    action: "inspect" as const,
    previous: null,
  };
  await assert.rejects(ordinary.admin.runtimes(), { code: "FORBIDDEN" });
  await assert.rejects(ordinary.admin.operate(input), { code: "FORBIDDEN" });
  const admin = owner("administrator", ["admin"]);
  assert.deepEqual(await admin.admin.runtimes(), []);
  await assert.rejects(admin.admin.operate(input), {
    code: "PRECONDITION_REQUIRED",
  });
  const verified = owner("administrator", ["admin"], true);
  await assert.rejects(verified.admin.operate(input), {
    code: "PRECONDITION_FAILED",
  });
  assert.equal(hostRequests.length, requestsBefore);
});

test("a completed callback cannot be reused to replace the connected installation", async () => {
  const caller = owner("single-use");
  const state = new URL(
    (await caller.github.connectGithub()).url,
  ).searchParams.get("state");
  assert.ok(state);
  assert.equal(
    (
      await caller.github.verifyGithubInstall({
        installationId: "456",
        state,
        code: "valid-code",
      })
    ).app,
    "Fixture App",
  );
  await assert.rejects(
    caller.github.verifyGithubInstall({
      installationId: "789",
      state,
      code: "reused-code",
    }),
    { code: "BAD_REQUEST" },
  );
  assert.deepEqual(await caller.github.getGithubConnected(), {
    connected: true,
  });
});

test("a callback cannot connect an installation the returning GitHub user cannot access", async () => {
  const caller = owner("installation-access");
  const state = new URL(
    (await caller.github.connectGithub()).url,
  ).searchParams.get("state");
  assert.ok(state);
  await assert.rejects(
    caller.github.verifyGithubInstall({
      installationId: "789",
      state,
      code: "valid-code",
    }),
    { code: "FORBIDDEN" },
  );
  assert.deepEqual(await caller.github.getGithubConnected(), {
    connected: false,
  });
});

test("starting another GitHub connection invalidates the previous callback state", async () => {
  const caller = owner("rotate-state");
  const first = new URL(
    (await caller.github.connectGithub()).url,
  ).searchParams.get("state");
  const second = new URL(
    (await caller.github.connectGithub()).url,
  ).searchParams.get("state");
  assert.ok(first);
  assert.ok(second);
  assert.notEqual(first, second);
  await assert.rejects(
    caller.github.verifyGithubInstall({
      installationId: "456",
      state: first,
      code: "stale-code",
    }),
    { code: "BAD_REQUEST" },
  );
});

test("a new connection remains usable when legacy duplicate installation rows exist", async () => {
  await fixtures.query(
    `INSERT INTO "GithubAppInstallations" ("userId", "createdBy") VALUES ('legacy-duplicate', 'legacy-duplicate'), ('legacy-duplicate', 'legacy-duplicate')`,
  );
  const caller = owner("legacy-duplicate");
  const state = new URL(
    (await caller.github.connectGithub()).url,
  ).searchParams.get("state");
  assert.ok(state);
  await caller.github.verifyGithubInstall({
    installationId: "456",
    state,
    code: "valid-code",
  });
  assert.deepEqual(await caller.github.getGithubConnected(), {
    connected: true,
  });
});

test("a failed receipt write leaves one unknown operation across concurrent callers and a fresh read", async () => {
  const targetId = "d4a83121-b261-4b53-a07c-2ee082413c68";
  const runtimeId = "a".repeat(64);
  const operator = () => owner("runtime-owner", ["admin"], true).admin;
  await fixtures.query(`
    INSERT INTO "Projects" (id, name, "userId", "createdBy")
    VALUES (490, 'Node test', 'runtime-owner', 'runtime-owner');
    INSERT INTO "Apps" (id, "appName", "projectId", "gitProvider", "repoId", "createdBy")
    VALUES (490, 'Controlled runtime', 490, 'github', 490, 'runtime-owner');
    INSERT INTO "Deployments" (id, "appId", "repoId", branch, commit, status, env, "userId", "createdBy")
    VALUES (491, 490, 490, 'main', 'fixture', 'success', 'production', 'runtime-owner', 'runtime-owner');
    INSERT INTO "DisposableTargets" (id, "databaseName","clusterId","hostId","projectId","ownerId",inventory)
    SELECT '${targetId}', current_database(), system_identifier::text, 'fixture-host', 490, 'runtime-owner',
      '{"apps":[{"id":490,"deployments":[491]}],"artifacts":[{"kind":"runtime","id":"${runtimeId}","deploymentId":491}]}'
    FROM pg_control_system();
    ALTER TABLE "NodeOperations" ADD CONSTRAINT fail_receipt CHECK ("finishedAt" IS NULL);
  `);
  const input = {
    targetId,
    runtimeId,
    action: "inspect" as const,
    previous: null,
  };
  // A recorded start can still be under worker recovery.
  assert.deepEqual(await operator().runtimes(), []);
  await assert.rejects(operator().operate(input), {
    code: "PRECONDITION_FAILED",
  });
  await fixtures.query(
    'UPDATE "Deployments" SET "executionComplete" = true WHERE id = 491',
  );
  const outcomes = await Promise.allSettled([
    operator().operate(input),
    operator().operate(input),
  ]);
  for (const result of outcomes) {
    assert.equal(result.status, "rejected");
    assert.equal(result.reason.code, "PRECONDITION_FAILED");
  }
  const [runtime] = await operator().runtimes();
  assert.ok(runtime?.last);
  assert.equal(runtime.last.state, "unknown");
  assert.equal(runtime.last.finishedAt, null);
  assert.equal(runtime.last.revision, 1);
  const commands = async () =>
    (await operator().audit({ category: "command" })).items;
  const pending = await commands();
  assert.deepEqual(
    pending.map((item) => item.action),
    ["Runtime inspection requested"],
  );
  assert.equal(JSON.stringify(pending).includes(runtimeId), false);
  await fixtures.query(
    'ALTER TABLE "NodeOperations" DROP CONSTRAINT fail_receipt',
  );
  const previous = runtime.last.id;
  await assert.rejects(
    operator().operate({ ...input, action: "start", previous }),
    { code: "PRECONDITION_FAILED" },
  );
  await operator().operate({ ...input, previous });
  const [rechecked] = await operator().runtimes();
  assert.equal(rechecked?.last?.revision, 2);
  assert.ok(rechecked?.last?.finishedAt);
  // An unrelated response from this fixture is never a runtime receipt.
  assert.equal(rechecked.last.state, "unknown");
  assert.deepEqual(
    (await commands()).map((item) => item.action),
    [
      "Runtime result unconfirmed",
      "Runtime inspection requested",
      "Runtime inspection requested",
    ],
  );
  await fixtures.query('UPDATE "Apps" SET "desiredGeneration"=1 WHERE id=490');
  assert.deepEqual(await operator().runtimes(), []);
  await assert.rejects(
    operator().operate({ ...input, previous: rechecked.last.id }),
    { code: "PRECONDITION_FAILED" },
  );
});

test("audit pages recheck scope, bound identical timestamps and expire after 365 days", async () => {
  const auditor = owner("audit-reader", ["admin"]).admin;
  const other = owner("audit-neighbor", ["admin"]).admin;
  await fixtures.query(`
    INSERT INTO "SecurityAudit" ("principalId", category, actor, action, "createdAt")
      SELECT 'audit-reader','identity','Owner','Signed in',statement_timestamp()-interval '8760 hours' FROM generate_series(1,251);
    INSERT INTO "SecurityAudit" ("principalId", category, actor, action, "createdAt")
      SELECT 'audit-reader','identity','Owner','Session revoked',statement_timestamp()-interval '8759 hours' FROM generate_series(1,11);
    INSERT INTO "SecurityAudit" ("principalId", category, actor, action)
      SELECT 'audit-neighbor','identity','Owner','Signed in' FROM generate_series(1,20);
  `);
  const first = await auditor.audit({});
  assert.deepEqual((await auditor.audit({ days: 30 })).items, []);
  assert.equal((await other.audit({ days: 1 })).items.length, 10);
  await assert.rejects(auditor.audit({ days: 999 as 30 }), {
    code: "BAD_REQUEST",
  });
  assert.equal(first.items.length, 10);
  assert.equal(first.older, true);
  const before = first.items.at(-1)!.id;
  const second = await auditor.audit({ before });
  assert.equal(second.older, false);
  assert.equal(second.items.length, 1);
  assert.equal(second.items[0]?.action, "Session revoked");
  assert.ok(!first.items.some((item) => item.id === second.items[0]?.id));
  assert.deepEqual(await other.audit({ before }), { items: [], older: false });
  assert.deepEqual(await auditor.audit({ before, category: "policy" }), {
    items: [],
    older: false,
  });
  await assert.rejects(
    auditor.audit({ ...{ ownerId: "audit-neighbor" }, category: "identity" }),
    { code: "BAD_REQUEST" },
  );
  await assert.rejects(auditor.audit({ before: "invalid" }), {
    code: "BAD_REQUEST",
  });
  await assert.rejects(
    fixtures.query('DELETE FROM "SecurityAudit" WHERE id=$1', [before]),
  );
  await assert.rejects(
    fixtures.query('UPDATE "SecurityAudit" SET actor=actor WHERE id=$1', [
      before,
    ]),
  );
  const { pruneSecurityAudit } = await import("../src/services/security-audit");
  const counts = await Promise.all([
    Effect.runPromise(pruneSecurityAudit()),
    Effect.runPromise(pruneSecurityAudit()),
  ]);
  assert.ok(counts.every((count) => count <= 250));
  assert.equal(counts[0]! + counts[1]!, 251);
  assert.equal(await Effect.runPromise(pruneSecurityAudit()), 0);
  assert.deepEqual(await auditor.audit({ before }), second);
});

test("audit cleanup skips locked secret receipts and retains both copies inside the window", async () => {
  const { pruneSecurityAudit } = await import("../src/services/security-audit");
  const prune = () =>
    Effect.runPromise(pruneSecurityAudit().pipe(Effect.timeout("10 seconds")));
  const account = "audit-maintenance";

  await fixtures.query(
    `WITH receipts AS (
      INSERT INTO "SecretAccessEvents" ("actorId","projectId","serviceId","environmentId",action,"createdAt")
      SELECT $1,1,gen_random_uuid(),gen_random_uuid(),'list',
        statement_timestamp() - CASE WHEN i <= 252 THEN interval '366 days' ELSE interval '364 days' END
      FROM generate_series(1,253) AS rows(i)
      RETURNING id,"actorId","createdAt"
    )
    INSERT INTO "SecurityAudit" (id,"principalId",category,actor,action,"createdAt")
    SELECT id,"actorId",'secret','Owner','Secrets listed',"createdAt" FROM receipts`,
    [account],
  );

  // A different connection holds the oldest pair while maintenance drains the rest.
  await fixtures.query("BEGIN");
  try {
    const locked = await fixtures.query(
      `SELECT a.id FROM "SecurityAudit" a JOIN "SecretAccessEvents" e USING (id)
       WHERE a."principalId"=$1 ORDER BY a."createdAt",a.id LIMIT 1 FOR UPDATE OF a,e`,
      [account],
    );
    assert.equal(locked.rowCount, 1);
    assert.equal(await prune(), 500);
    assert.equal(await prune(), 2);
    assert.equal(await prune(), 0);
  } finally {
    await fixtures.query("ROLLBACK");
  }

  assert.equal(await prune(), 2);
  const kept = await fixtures.query(
    `SELECT a.id FROM "SecurityAudit" a JOIN "SecretAccessEvents" e USING (id)
     WHERE a."principalId"=$1 AND e."actorId"=$1
       AND a."createdAt">statement_timestamp()-interval '365 days'`,
    [account],
  );
  assert.equal(kept.rowCount, 1);
});

test("snapshot audit follows the transaction, including a worker failure and a replay", async () => {
  const { database } = await import("@repo/database");
  const { requestBackup } = await import("../src/services/postgres-backups");
  await fixtures.query(
    `INSERT INTO "UserAccounts" ("ownerId",plan) VALUES ('snapshot-audit','Free')`,
  );
  const {
    rows: [source],
  } = await fixtures.query<import("../src/services/postgres-backups").Source>(`
    WITH project AS (
      INSERT INTO "Projects" (name,"userId","createdBy")
      VALUES ('Snapshot','snapshot-audit','snapshot-audit') RETURNING *
    ), service AS (
      INSERT INTO "ProjectServices" ("projectId",kind,name,"createdBy")
      SELECT id,'database','Private data',"userId" FROM project RETURNING id
    )
    INSERT INTO "ResourceStarts" ("ownerId","requestId","projectId","environmentId","serviceId",workload,hardware,state,deadline,plan)
    SELECT p."userId",gen_random_uuid(),p.id,p."productionEnvironmentId",s.id,'database','{}','released',now(),'Free'
    FROM project p, service s
    RETURNING "ownerId","requestId","projectId","environmentId","serviceId",gen_random_uuid() as "executionId",gen_random_uuid() as "volumeId"
  `);
  assert.ok(source);
  const admin = owner(source.ownerId, ["admin"]).admin;
  const input = {
    action: "snapshot",
    submissionId: crypto.randomUUID(),
  } as const;
  const submit = () =>
    database.transaction((tx) => requestBackup(tx, source, "Free", input));
  await assert.rejects(
    database.transaction(async (tx) => {
      await requestBackup(tx, source, "Free", input);
      throw new Error("Interrupted commit");
    }),
    /Interrupted commit/,
  );
  assert.deepEqual((await admin.audit({})).items, []);
  const claim = await submit();
  assert.equal((await submit()).id, claim.id);
  await fixtures.query(
    `UPDATE "PostgresBackups" SET state='failed',failure='archive' WHERE id=$1`,
    [claim.id],
  );
  const events = await admin.audit({ category: "backup" });
  assert.deepEqual(
    events.items.map(({ actor, action }) => [actor, action]),
    [
      ["Backup worker", "Backup failed"],
      ["Owner", "Snapshot requested"],
    ],
  );
  assert.equal(JSON.stringify(events).includes(source.volumeId), false);
  assert.equal((await admin.health()).backup, claim.id);
  assert.equal(
    (await owner("foreign-auditor", ["admin"]).admin.health()).backup,
    null,
  );
  await fixtures.query(
    `UPDATE "ProjectServices" SET "createdBy"='foreign-auditor' WHERE id=$1`,
    [source.serviceId],
  );
  assert.equal((await admin.health()).backup, null);
  assert.deepEqual((await admin.audit({ category: "backup" })).items, []);
});

test("health follows current allowance and undelivered notices without exposing another account", async () => {
  const id = "notice-health";
  const viewer = owner(id, ["admin"]);
  const foreign = owner("audit-no-notices", ["admin"]);
  await assert.rejects(owner(id).admin.health(), { code: "FORBIDDEN" });
  await viewer.account.plan();
  await fixtures.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"=$1`,
    [id],
  );
  const failed = await fixtures.query(
    `UPDATE "OwnerNotices" SET status='failed',"dueAt"=null WHERE "ownerId"=$1 RETURNING id`,
    [id],
  );
  assert.equal(failed.rowCount, 1);
  const degraded = await viewer.admin.health();
  assert.equal(degraded.quota, true);
  assert.equal(degraded.notification, failed.rows[0].id);
  assert.equal((await foreign.admin.health()).quota, false);
  assert.equal((await foreign.admin.health()).notification, null);
  await fixtures.query(
    `INSERT INTO "ComputeExtensions" ("purchaseId","ownerId","monthStart","catalogVersion","carryForwardMonths","expiresOn","grantedMilliCuMs")
    SELECT gen_random_uuid(),"ownerId","monthStart","catalogVersion",0,"monthStart"+interval '1 month',3600000000
    FROM "MonthlyComputeGrants" WHERE "ownerId"=$1`,
    [id],
  );
  assert.equal((await viewer.admin.health()).quota, false);
  assert.equal((await viewer.admin.health()).notification, failed.rows[0].id);
});

test("the audit store refuses free-form diagnostics and a failed receipt blocks policy changes", async () => {
  const id = crypto.randomUUID();
  const admin = owner("strict-audit", ["admin"], true).admin;
  await assert.rejects(
    fixtures.query(`INSERT INTO "SecurityAudit" ("principalId", category, actor, action)
    VALUES ('strict-audit','policy','Operator','Unrestricted customer text')`),
  );
  await fixtures.query(
    `INSERT INTO "ProvisioningPools" (id, "operatorId", name, "costPaise")
    VALUES ($1, 'strict-audit', 'Review', 0)`,
    [id],
  );
  await fixtures.query(
    `ALTER TABLE "SecurityAudit" ADD CONSTRAINT interrupt_policy CHECK ("principalId"<>'strict-audit') NOT VALID`,
  );
  try {
    await assert.rejects(
      admin.savePool({
        id,
        revision: 0,
        enabled: true,
        maxNodes: 2,
        budgetPaise: 0,
        costApproved: false,
      }),
      { code: "PRECONDITION_FAILED" },
    );
  } finally {
    await fixtures.query(
      `ALTER TABLE "SecurityAudit" DROP CONSTRAINT interrupt_policy`,
    );
  }
  assert.equal((await admin.provisioningPools())[0]?.revision, 0);
  assert.deepEqual((await admin.audit({})).items, []);
});
