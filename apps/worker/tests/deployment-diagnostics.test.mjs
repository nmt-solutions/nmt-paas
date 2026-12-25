import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import console from "node:console";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import { Duplex, Readable, Writable } from "node:stream";
import Docker from "dockerode";
import { format } from "node:util";
import test, { mock } from "node:test";
import pg from "pg";
import { readHistoryLogs } from "./history.mjs";
import process from "node:process";
import { URL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { deploymentFixture } from "../test/fixtures/deployment.ts";

test(
  "production deployment diagnostics redact fixture credentials and environment values",
  {
    skip:
      !process.env.TEST_DATABASE_URL &&
      "Set TEST_DATABASE_URL to a disposable local PostgreSQL server",
  },
  async (t) => {
    const admin = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
    });
    const name = `diagnostics_${crypto.randomBytes(6).toString("hex")}`;
    await admin.query(`CREATE DATABASE "${name}"`);
    const url = new URL(process.env.TEST_DATABASE_URL);
    url.pathname = `/${name}`;
    const fixtureDb = new pg.Pool({ connectionString: url.href });
    let database;
    t.after(async () => {
      await database?.$client.end();
      await fixtureDb.end();
      await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
      await admin.end();
    });
    const migrations = new URL(
      "../../../packages/database/database/development/",
      import.meta.url,
    );
    const directories = (await fs.readdir(migrations, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && /^\d+_/.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    for (const directory of directories) {
      await fixtureDb.query(
        await fs.readFile(
          new URL(`${directory}/migration.sql`, migrations),
          "utf8",
        ),
      );
    }
    Object.assign(process.env, {
      DEV_DATABASE_URL: url.href,
      PROD_DATABASE_URL: url.href,
      DB_ENV: "development",
      BASE_DOMAIN: "example.test",
      GITHUB_APP_ID: "1",
      GITHUB_APP_SLUG: "fixture",
      GITHUB_APP_PRIVATE_KEY: "fixture-private-key",
      GITHUB_PAT: "fixture-registry-token",
      GITHUB_USER_NAME: "fixture-owner",
      ENV_ENCRYPTION_KEY: "11".repeat(32),
      REDIS_HOST: "localhost",
      REDIS_PORT: "6379",
      REDIS_PASSWORD: "fixture-redis-password",
    });

    let processJob;
    mock.module("bullmq", {
      namedExports: {
        Worker: class extends EventEmitter {
          constructor(_name, processor) {
            super();
            processJob = processor;
          }
          async close() {}
        },
      },
    });
    mock.module("ioredis", { defaultExport: class {} });
    mock.module("octokit", {
      namedExports: {
        Octokit: { defaults: () => class {} },
        App: class {
          async getInstallationOctokit() {
            return {
              request: async (route) => ({
                data:
                  route === "GET /repositories/{repository_id}"
                    ? {
                        id: 1,
                        clone_url:
                          "https://github.com/fixture-owner/fixture-app.git",
                      }
                    : { account: { login: "fixture-owner" } },
              }),
              auth: async () => ({ token: "fixture-clone-token" }),
            };
          }
        },
      },
    });

    let deploymentId;
    let failureStage = "clone";
    const builders = new Map();
    let docker = {
      checkAuth: async () => {
        throw new Error(
          "Local build/start must not authenticate with a registry",
        );
      },
      pull: async () => Readable.from([]),
      listContainers: async () => [],
      getContainer: (id) => builders.get(id),
      getImage: () => ({
        inspect: async () => {
          throw Object.assign(new Error("No such image"), { statusCode: 404 });
        },
      }),
      modem: { followProgress: (_stream, callback) => callback(null) },
      createContainer: async ({ Labels }) => {
        const id = `builder-${deploymentId}`;
        const builder = {
          id,
          start: async () => {},
          remove: async () => {
            builders.delete(id);
          },
          inspect: async () => ({ Name: `/${id}`, Config: { Labels } }),
          exec: async ({ Cmd, Tty, Env }) => {
            const command = Cmd.join(" ");
            const fails =
              failureStage === "clone"
                ? command.includes("git clone")
                : command.includes("npm run build");
            if (fails && failureStage === "environment") {
              assert.equal(Env?.length ?? 0, 0);
            }
            return {
              modem: new Docker().modem,
              start: async () => {
                const chunks =
                  fails && failureStage === "environment"
                    ? [
                        "configuration rejected fixture-app-",
                        "secret-value\ncheck build configuration\n",
                      ]
                    : fails
                      ? [
                          "git: repository access denied\nhttps://x-access-token:fixture-clone-",
                          "token@github.com/fixture-owner/fixture-app.git\n",
                        ]
                      : ["command completed\n"];
                // Docker exec without TTY sends multiplex headers between frames.
                const readable = Readable.from(
                  chunks.map((chunk) => {
                    if (Tty) return chunk;
                    const header = Buffer.alloc(8);
                    header[0] = 1;
                    header.writeUInt32BE(Buffer.byteLength(chunk), 4);
                    return Buffer.concat([header, Buffer.from(chunk)]);
                  }),
                );
                if (Tty) return readable;
                return Duplex.from({
                  readable,
                  writable: new Writable({
                    write(_chunk, _encoding, done) {
                      done();
                    },
                  }),
                });
              },
              inspect: async () => ({ ExitCode: fails ? 128 : 0 }),
            };
          },
        };
        builders.set(id, builder);
        return builder;
      },
    };
    mock.module("dockerode", {
      defaultExport: class {
        constructor() {
          return docker;
        }
      },
    });

    ({ database } = await import("@repo/database"));
    const { getUserApp } = await import("@repo/database/access-layer/apps.dal");
    const schema = await import("@repo/database/schema");
    const [project] = await database
      .insert(schema.Projects)
      .values({
        name: "fixture",
        userId: "fixture-user",
        createdBy: "fixture-user",
      })
      .returning();
    const [app] = await database
      .insert(schema.Apps)
      .values({
        appName: "fixture-app",
        projectId: project.id,
        gitProvider: "github",
        repoId: 1,
        createdBy: "fixture-user",
      })
      .returning();
    await database.insert(schema.AppDomains).values({
      appId: app.id,
      domain: "fixture.example.test",
      env: "production",
      userId: "fixture-user",
      createdBy: "fixture-user",
    });
    await database.insert(schema.FrameworkConfig).values({
      appId: app.id,
      framework: "node",
      rootDirectory: "./",
      installCommand: "npm ci",
      buildCommand: "npm run build",
      startCommand: "npm start",
      outputDirectory: "dist",
      port: 3000,
      createdBy: "fixture-user",
    });
    await database.insert(schema.GithubAppInstallations).values({
      installationId: 1,
      userId: "fixture-user",
      createdBy: "fixture-user",
    });
    const [deployment] = await database
      .insert(schema.Deployments)
      .values({
        appId: app.id,
        repoId: 1,
        branch: "main",
        commit: "abc123",
        env: "production",
        userId: "fixture-user",
        createdBy: "fixture-user",
      })
      .returning();
    deploymentId = deployment.id;

    const output = [];
    t.mock.method(console, "log", (...args) => output.push(format(...args)));
    t.mock.method(console, "error", (...args) => output.push(format(...args)));
    // Deliver through the production BullMQ callback; only vendor boundaries
    // (queue, Docker and GitHub) are deterministic. Persistence is PostgreSQL.
    const { startDeploymentWorker } =
      await import("../src/workers/deployment.worker.ts");
    const consumer = await startDeploymentWorker();
    t.after(consumer.close);
    await assert.rejects(
      processJob({
        data: { userId: "fixture-user", deploymentId, operation: "cleanup" },
      }),
      /Invalid deployment delivery/,
    );
    let failure;
    await assert.rejects(
      processJob({ data: { userId: "fixture-user", deploymentId } }),
      (error) => {
        failure = error;
        return true;
      },
    );
    const view = await getUserApp(app.id, "fixture-user");
    const messages = (
      await readHistoryLogs(app.id, deploymentId, "fixture-user")
    )
      .map((log) => log.message)
      .join("\n");
    assert.equal(view.deployments[0].status, "failed");
    assert.deepEqual(
      view.deployments[0].cleanup.artifacts.map(({ id, kind, status }) => ({
        id,
        kind,
        status,
      })),
      [{ id: `builder-${deploymentId}`, kind: "builder", status: "complete" }],
    );
    assert.equal(view.deployments[0].cleanup.status, "complete");
    const diagnostics = `${output.join("\n")}\n${messages}\n${format(failure)}`;
    assert.ok(
      !diagnostics.includes("fixture-clone-token"),
      "fixture clone token leaked through production diagnostics",
    );
    assert.match(diagnostics, /clon(?:e|ing)/i);
    assert.match(diagnostics, /exit code 128/i);
    assert.match(messages, /repository access denied/);
    assert.match(messages, /\[REDACTED\]/);

    failureStage = "environment";
    const iv = Buffer.alloc(12, 2);
    const cipher = crypto.createCipheriv(
      "aes-256-gcm",
      Buffer.from("11".repeat(32), "hex"),
      iv,
    );
    const encrypted = Buffer.concat([
      cipher.update("fixture-app-secret-value"),
      cipher.final(),
    ]);
    await database.insert(schema.EnvVars).values({
      projectId: project.id,
      env: "production",
      key: "APP_PASSWORD",
      encryptedValue: [iv, cipher.getAuthTag(), encrypted]
        .map((part) => part.toString("base64"))
        .join(":"),
      createdBy: "fixture-user",
    });
    const [nextDeployment] = await database
      .insert(schema.Deployments)
      .values({
        appId: app.id,
        repoId: 1,
        branch: "main",
        commit: "def456",
        env: "production",
        userId: "fixture-user",
        createdBy: "fixture-user",
      })
      .returning();
    deploymentId = nextDeployment.id;
    output.length = 0;
    await assert.rejects(
      processJob({ data: { userId: "fixture-user", deploymentId } }),
      (error) => {
        failure = error;
        return true;
      },
    );
    const updatedView = await getUserApp(app.id, "fixture-user");
    assert.equal(
      updatedView.deployments.find((item) => item.id === deploymentId).cleanup
        .status,
      "complete",
    );
    const envMessages = (
      await readHistoryLogs(app.id, deploymentId, "fixture-user")
    )
      .map((log) => log.message)
      .join("\n");
    const envDiagnostics = `${output.join("")}\n${envMessages}\n${format(failure)}`;
    assert.ok(
      !envDiagnostics.includes("fixture-app-secret-value"),
      "configured environment value leaked through production diagnostics",
    );
    assert.match(envDiagnostics, /Build application failed \(exit code 128\)/);
    assert.match(envMessages, /check build configuration/);
    assert.match(envMessages, /\[REDACTED\]/);

    failureStage = "authentication";
    const [authDeployment] = await database
      .insert(schema.Deployments)
      .values({
        appId: app.id,
        repoId: 1,
        branch: "main",
        commit: "fed987",
        env: "production",
        userId: "fixture-user",
        createdBy: "fixture-user",
      })
      .returning();
    deploymentId = authDeployment.id;
    output.length = 0;
    // Authentication now belongs to publication, after local start. Preserve
    // the original status/code/redaction checks at that actual vendor boundary.
    const registryFixture = await deploymentFixture({
      pushOutput: () => [
        '{"error":"registry authorization rejected: fixture-registry-token (HTTP 403)"}\n',
      ],
    });
    t.after(registryFixture.close);
    docker = registryFixture.docker;
    await processJob({ data: { userId: "fixture-user", deploymentId } });
    const started = await docker
      .getContainer(`deployment-${deploymentId}`)
      .inspect();
    const { getPublication } =
      await import("@repo/database/access-layer/deployment-publication.dal");
    for (let count = 0; count < 100; count++) {
      if (
        (await getPublication(deploymentId, "fixture-user"))?.status ===
        "failed"
      )
        break;
      await delay(20);
    }
    await assert.rejects(
      processJob({
        data: { userId: "fixture-user", deploymentId, operation: "publish" },
      }),
      (error) => {
        failure = error;
        return true;
      },
    );
    const publication = await getPublication(deploymentId, "fixture-user");
    const authMessages = [
      ...(await readHistoryLogs(app.id, deploymentId, "fixture-user")).map(
        (log) => log.message,
      ),
      publication.lastError,
    ].join("\n");
    const authDiagnostics = `${output.join("\n")}\n${authMessages}\n${format(failure)}`;
    assert.ok(
      !authDiagnostics.includes("fixture-registry-token"),
      "registry credential leaked through Docker API failure diagnostics",
    );
    assert.match(authMessages, /authorization rejected/);
    assert.match(authMessages, /HTTP 403/);
    assert.equal(publication.status, "failed");
    const authView = await getUserApp(app.id, "fixture-user");
    assert.equal(
      authView.deployments.find((item) => item.id === deploymentId).status,
      "success",
    );
    const current = await docker.getContainer(started.Id).inspect();
    assert.equal(current.Id, started.Id);
    assert.equal(current.State.Running, true);
  },
);
