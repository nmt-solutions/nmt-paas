import { randomBytes } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { Client } from "pg";

const run = promisify(execFile);

// Allow executable lookup without forwarding PG settings or local credentials.
export const toolEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(([name]) =>
    ["path", "systemroot"].includes(name.toLowerCase()),
  ),
);

async function freePort() {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  listener.close();
  await once(listener, "close");
  if (!address || typeof address === "string")
    throw new Error("Missing loopback port");
  return address.port;
}

export async function managementPostgres() {
  const scope = new AsyncDisposableStack();
  const root = await mkdtemp(resolve("../../.console-e2e-management-"));
  scope.defer(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const password = randomBytes(32).toString("hex");
  const passwordFile = join(root, "password");
  await writeFile(passwordFile, password, { mode: 0o600 });
  const options = {
    windowsHide: true,
    timeout: 45000,
    cwd: root,
    env: {
      NODE_ENV: "test" as const,
      ...toolEnvironment,
      TEMP: root,
      TMP: root,
      HOME: root,
    },
  };

  async function cluster(name: string, restored = false, clusterName = name) {
    const directory = join(root, name);
    const port = await freePort();
    const url =
      "postgres://postgres:" + password + "@127.0.0.1:" + port + "/postgres";
    if (!restored) {
      await run(
        "initdb",
        [
          "-D",
          directory,
          "-U",
          "postgres",
          "-A",
          "scram-sha-256",
          "--pwfile",
          passwordFile,
          "--encoding=UTF8",
          "--locale=C",
          "--no-sync",
        ],
        options,
      );
    }
    let started = false;
    async function stop() {
      if (!started) return;
      await run(
        "pg_ctl",
        ["-D", directory, "-m", "fast", "-w", "stop"],
        options,
      );
      started = false;
    }
    scope.defer(stop);
    execFileSync(
      "pg_ctl",
      [
        "-D",
        directory,
        "-l",
        join(root, name + ".log"),
        "-w",
        "-o",
        `-p ${port} -h 127.0.0.1 -c cluster_name=${clusterName} -c wal_keep_size=256MB -c shared_buffers=16MB`,
        "start",
      ],
      { ...options, stdio: "ignore" },
    );
    started = true;
    async function connect() {
      const client = new Client({
        connectionString: url,
        connectionTimeoutMillis: 5000,
      });
      await client.connect();
      return client;
    }
    return { url, connect, stop, directory, name };
  }

  try {
    const source = await cluster("origin");
    const authority = await cluster("custody");
    const reader = new URL(authority.url);
    reader.username = "coordinator";
    reader.password = randomBytes(32).toString("hex");
    const custody = await authority.connect();
    const db = await source.connect();
    try {
      const migrations = resolve(
        "../../packages/database/database/development",
      );
      for (const directory of (await readdir(migrations)).sort()) {
        await db.query(
          await readFile(join(migrations, directory, "migration.sql"), "utf8"),
        );
      }
      await custody.query(
        await readFile(join(migrations, "../control-authority.sql"), "utf8"),
      );
      await custody.query("SELECT set_config('fixture.reader', $1, false)", [
        reader.password,
      ]);
      await custody.query(`DO $$ BEGIN
        EXECUTE format('CREATE ROLE coordinator LOGIN PASSWORD %L', current_setting('fixture.reader'));
      END $$;
      GRANT SELECT (epoch,phase,activation) ON "ControlAuthority" TO coordinator`);
    } finally {
      await db.end();
      await custody.end();
    }
    async function physicalBase(origin: typeof source, base: string) {
      const client = await origin.connect();
      try {
        // PostgreSQL brackets the physical base and returns its backup label.
        // The WAL tail will include changes committed *after* this copy.
        await client.query("SELECT pg_backup_start('management', true)");
        await cp(origin.directory, base, {
          recursive: true,
          filter: (path) =>
            ![
              "postmaster.pid",
              "postmaster.opts",
              "pg_wal",
              "pg_stat_tmp",
            ].includes(basename(path)),
        });
        const result = await client.query(
          "SELECT labelfile FROM pg_backup_stop(false)",
        );
        await writeFile(join(base, "backup_label"), result.rows[0].labelfile);
        await mkdir(join(base, "pg_stat_tmp"));
      } finally {
        await client.end();
      }
    }

    async function snapshot(keepOldWal = false) {
      await physicalBase(source, join(root, "base"));
      if (keepOldWal) {
        await cp(join(source.directory, "pg_wal"), join(root, "old_wal"), {
          recursive: true,
        });
      }
    }

    async function standby(origin: typeof source) {
      // These replicas have no upstream. Both retain the original name
      // and can keep serving stale state after their leaders have moved on.
      const name = origin.name + "-standby";
      const directory = join(root, name);
      await physicalBase(origin, directory);
      await cp(join(origin.directory, "pg_wal"), join(directory, "pg_wal"), {
        recursive: true,
      });
      await writeFile(join(directory, "standby.signal"), "");
      const replica = await cluster(name, true, origin.name);
      const replicaReader = new URL(origin === authority ? reader : source.url);
      replicaReader.port = new URL(replica.url).port;
      return { ...replica, reader: replicaReader.toString() };
    }

    async function restore(epoch: string, stale = false) {
      if (!/^[a-f0-9-]{36}$/.test(epoch))
        throw new Error("Invalid recovery identity");
      await source.stop();
      const name = "nmt-" + epoch;
      const copy = stale ? "stale" : name;
      const target = join(root, copy);
      // Exclusive creation and a private temporary parent. Never overlay a cluster.
      await mkdir(target);
      await cp(join(root, "base"), target, { recursive: true, force: false });
      const wal = stale
        ? join(root, "old_wal")
        : join(source.directory, "pg_wal");
      await cp(wal, join(target, "pg_wal"), {
        recursive: true,
      });
      return cluster(copy, true, name);
    }
    return {
      source,
      authority,
      standby,
      reader: reader.toString(),
      snapshot,
      restore,
      [Symbol.asyncDispose]: () => scope.disposeAsync(),
    };
  } catch (error) {
    await scope.disposeAsync();
    throw error;
  }
}
