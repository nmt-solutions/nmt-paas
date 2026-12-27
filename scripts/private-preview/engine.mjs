import {
  readFileSync,
  existsSync,
  writeFileSync,
  renameSync,
  mkdirSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { homedir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { request } from "node:http";

import Docker from "dockerode";
import * as Effect from "effect/Effect";
import { createDeploymentExecutor } from "../../apps/worker/src/deployment/execute-deployment.ts";
import { createDockerCommandAdapter } from "../../apps/worker/src/deployment/docker-command-adapter.ts";
import { consumeDeployments } from "../../apps/worker/src/workers/consume-deployments.ts";

export const root = join(homedir(), ".local/share/nmt-preview");
const credential = (name) =>
  readFileSync(join(root, "keys", name), "utf8").trim();
const url =
  "postgresql://nmt_app:" +
  encodeURIComponent(credential("pg-app")) +
  "@127.0.0.1:15432/nmt_preview";
const zone = "preview.internal";
Object.assign(process.env, {
  DEV_DATABASE_URL: url,
  PROD_DATABASE_URL: url,
  BASE_DOMAIN: zone,
  REDIS_HOST: "127.0.0.1",
  REDIS_PORT: "16379",
  REDIS_PASSWORD: credential("redis"),
});
const { database } = await import("@repo/database");
const { sql } = await import("@repo/database/drizzle-orm");
const { withAppLifecycle } =
  await import("@repo/database/access-layer/lifecycle");
const { workerConnection } = await import("@repo/redis/connection");
const docker = new Docker({ socketPath: join(root, "replica", "engine.sock") });
const bundles = join(root, "replica", "bundles");
mkdirSync(bundles, { recursive: true, mode: 0o700 });

export const catalog = () =>
  JSON.parse(readFileSync(join(root, "private", "apps.json"), "utf8"));

export function prepareSource(name, source) {
  const app = catalog()[name];
  if (!app || app.digest !== source || !/^[a-f0-9]{64}$/.test(source))
    throw Error("Revision not approved");
  const revision = join(bundles, source + ".commit");
  if (!existsSync(revision)) {
    const bundle = join(bundles, source + ".bundle");
    const commit = execFileSync(
      "python3",
      [
        join(import.meta.dirname, "source.py"),
        join(root, "private", "sources", source + ".tar"),
        bundle,
      ],
      { encoding: "utf8" },
    ).trim();
    writeFileSync(revision + ".part", commit);
    renameSync(revision + ".part", revision);
  }
  const commit = readFileSync(revision, "utf8");
  if (!/^[a-f0-9]{40}$/.test(commit)) throw Error("Invalid commit");
  return commit;
}

export async function saveRequest(job) {
  const commit = prepareSource(job.name, job.source);
  const result = await database.execute(sql`
    INSERT INTO "PreviewExecution" AS j(id,request_id,app,owner_id,source,revision,operation)
    VALUES(${job.id},${job.requestId},${job.name},${job.userId},${job.source},${commit},${job.action})
    ON CONFLICT(id) DO UPDATE SET id=j.id
    WHERE j.request_id=excluded.request_id AND j.owner_id=excluded.owner_id
      AND j.source=excluded.source AND j.app=excluded.app AND j.operation=excluded.operation
    RETURNING id`);
  if (!result.rows.length) throw Error("Conflicting deployment");
}

export async function lookup(id, userId) {
  const { rows } = await database.execute(
    sql`SELECT * FROM "PreviewExecution" WHERE id=${id} AND owner_id=${userId}`,
  );
  return rows[0];
}

export async function running(name) {
  const { rows } = await database.execute(
    sql`SELECT * FROM "PreviewExecution" WHERE app=${name} AND complete ORDER BY updated DESC, id DESC LIMIT 1`,
  );
  return rows[0]?.operation === "deploy" ? rows[0] : null;
}

export async function unsentResults() {
  const { rows } = await database.execute(
    sql`SELECT * FROM "PreviewExecution" WHERE pending_result IS NOT NULL ORDER BY updated`,
  );
  return rows;
}

export async function acknowledge(row) {
  await database.execute(sql`
    UPDATE "PreviewExecution" SET pending_result=NULL
    WHERE request_id=${row.request_id} AND pending_result=${row.pending_result}`);
}

async function snapshot(id, userId) {
  const row = await lookup(id, userId);
  if (!row) return;
  const app = catalog()[row.app];
  if (!app) return;
  return {
    canExecute: !row.complete && row.source === app.digest,
    status: row.phase,
    cleanup: row.cleanup,
    userId,
    appId: app.port,
    repoId: id,
    branch: "main",
    commit: row.revision,
    env: "preview",
    app: {
      appName: row.app,
      projectId: app.port,
      appDomains: [{ env: "preview", domain: row.app + "." + zone }],
      frameworkConfig: {
        port: 3000,
        rootDirectory: ".",
        installCommand: "npm ci --no-audit --no-fund",
        buildCommand: "npm run build",
        startCommand: "PORT=3000 npm start",
      },
    },
  };
}

const getDocker = async () => docker;
const createDeploymentLogs = async (log) => {
  // Worker diagnostics have already passed through the production redactor.
  const file = join(root, "replica", String(log.deploymentId) + ".log");
  const previous = existsSync(file) ? readFileSync(file, "utf8") : "";
  writeFileSync(file, (previous + log.message + "\n").slice(-65536), {
    mode: 0o600,
  });
};
const commands = createDockerCommandAdapter({
  getDocker,
  createDeploymentLogs,
});

export function probe(name, localPort) {
  return new Promise((resolve) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port: localPort ?? 18280,
        path: "/",
        headers: localPort ? {} : { host: name + "." + zone },
        timeout: 2500,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode >= 200 && res.statusCode < 400);
      },
    );
    req.once("timeout", () => req.destroy());
    req.once("error", () => resolve(false));
    req.end();
  });
}

export function startConsumer(report) {
  const executor = createDeploymentExecutor({
    hostedZones: [zone],
    getDocker,
    withAppLifecycle,
    getDeployment: snapshot,
    createDeploymentLogs,
    registry: { username: "preview", password: "", server: "localhost:5000" },
    registerLegacyDiagnostics: async () => {},
    getCloneSource: () =>
      Effect.succeed({
        url: "/tmp/source.bundle",
        authorization: () => Buffer.from("\n"),
      }),
    createBuilderContainer: async (scope, onAcquired) => {
      const row = await lookup(scope.deploymentId, scope.userId);
      const container = await commands.createBuilderContainer(
        scope,
        onAcquired,
      );
      const bundle = row.source + ".bundle";
      const archive = execFileSync(
        "tar",
        ["-C", bundles, "--transform=s/.*/source.bundle/", "-cf", "-", bundle],
        { maxBuffer: 40 * 1024 ** 2 },
      );
      await container.putArchive(archive, { path: "/tmp" });
      return container;
    },
    executeCommand: async (container, command, scope, dir, stage, auth) => {
      await commands.executeCommand(
        container,
        command,
        scope,
        dir,
        stage,
        auth,
      );
      if (auth)
        await commands.executeCommand(
          container,
          ["rm", "/tmp/source.bundle"],
          scope,
        );
    },
    getPublication: async (id, user) => (await lookup(id, user))?.publication,
    recordPublication: async (image, user) =>
      database.execute(sql`
      UPDATE "PreviewExecution" SET publication=${JSON.stringify({ ...image, status: "pending" })}::jsonb WHERE id=${image.deploymentId} AND owner_id=${user}`),
    updatePublication: async (id, status, user) =>
      database.execute(sql`
      UPDATE "PreviewExecution" SET publication=publication || ${JSON.stringify(status)}::jsonb WHERE id=${id} AND owner_id=${user}`),
    saveDeploymentCleanup: async (id, cleanup, user) =>
      database.execute(sql`
      UPDATE "PreviewExecution" SET cleanup=${JSON.stringify(cleanup)}::jsonb WHERE id=${id} AND owner_id=${user}`),
    updateDeployment: async ({ id, status }, user) => {
      await database.execute(
        sql`UPDATE "PreviewExecution" SET phase=${status},updated=now() WHERE id=${id} AND owner_id=${user}`,
      );
      if (!["success", "failed"].includes(status))
        await report(await lookup(id, user), status);
    },
  });

  const abort = new AbortController();
  const worker = consumeDeployments(
    workerConnection,
    async (job, signal) => {
      const row = await lookup(job.deploymentId, job.userId);
      if (!row || row.source !== catalog()[row.app]?.digest)
        throw Error("Unapproved job");
      if (!row.complete) {
        if (row.operation === "stop") {
          const current = await running(row.app);
          if (current) {
            const runtime = docker.getContainer("deployment-" + current.id);
            const info = await runtime.inspect();
            if (
              info.Config.Labels["nmt.app-id"] !==
              String(catalog()[row.app].port)
            )
              throw Error("Unexpected runtime");
            if (info.State.Running) await runtime.stop();
          }
        } else {
          await executor(job, signal);
          const deadline = Date.now() + 90000;
          while (!(await probe(row.app))) {
            if (Date.now() > deadline) throw Error("HTTP startup failed");
            await wait(1000);
          }
        }
        const phase = row.operation === "stop" ? "stopped" : "success";
        await database.execute(
          sql`UPDATE "PreviewExecution" SET complete=true,phase=${phase},
            pending_result=${row.operation === "stop" ? "stopped" : "live"},updated=now() WHERE id=${row.id}`,
        );
      }
      await report(
        await lookup(row.id, row.owner_id),
        row.operation === "stop" ? "stopped" : "live",
      );
    },
    abort.signal,
  );
  worker.on("failed", (job, error) => {
    console.warn("Delivery failed", job?.data.deploymentId, error.name);
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      void database
        .execute(
          sql`
        UPDATE "PreviewExecution" SET pending_result='failed',phase='failed',updated=now()
        WHERE id=${job.data.deploymentId} AND owner_id=${job.data.userId} AND NOT complete RETURNING *`,
        )
        .then(({ rows }) => rows.length && report(rows[0], "failed"))
        .catch(() => console.warn("Report pending"));
    }
  });
  return worker;
}
