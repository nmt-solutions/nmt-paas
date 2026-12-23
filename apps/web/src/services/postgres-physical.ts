import "server-only";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PostgresArchive } from "@repo/database/schema";
import type { ArchiveIdentity, privateBackupStore } from "./backup-objects";

// Supplied by the trusted attachment, never by an owner request. Scratch
// must be a separate bounded, encrypted filesystem outside the volume.
export type BackupAttachment = {
  scratch: string;
  address: string;
  port: number;
  caFile: string;
};

type Store = ReturnType<typeof privateBackupStore>;

export async function run(
  directory: string,
  signal: AbortSignal,
  binary: string,
  args: string[],
  connection?: Record<string, string>,
) {
  const env: NodeJS.ProcessEnv = {
    ...toolEnvironment(process.env),
    HOME: directory,
    TEMP: directory,
    TMPDIR: directory,
    APPDATA: directory,
    USERPROFILE: directory,
    ...connection,
  };
  try {
    const { stdout } = await promisify(execFile)(binary, args, {
      cwd: directory,
      windowsHide: true,
      signal,
      env,
      timeout: 900_000,
      maxBuffer: 64 * 1024,
    });
    return stdout;
  } catch {
    // Child output may identify customer files and credentials.
    throw new Error("PostgreSQL backup tool failed");
  }
}

// Do not inherit recovery, object-store or other management credentials.
export function toolEnvironment(system: NodeJS.ProcessEnv) {
  return {
    NODE_ENV: system.NODE_ENV,
    PATH: system.PATH,
    SystemRoot: system.SystemRoot,
  };
}

export async function backupScratch<T>(
  root: string,
  operation: (directory: string) => Promise<T>,
) {
  const directory = await mkdtemp(join(root, "nmt-base-"));
  try {
    return await operation(directory);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}

export async function createPhysicalBackup(
  directory: string,
  connection: BackupAttachment,
  scope: ArchiveIdentity,
  password: Buffer,
  signal: AbortSignal,
) {
  const passfile = join(directory, "password");
  await writeFile(
    passfile,
    Buffer.concat([
      Buffer.from("*:*:*:postgres:"),
      password,
      Buffer.from("\n"),
    ]),
    { mode: 0o600, flag: "wx" },
  );
  try {
    // A streamed WAL range includes the consistency checkpoint. Avoid
    // holding a slot on the writer if storage stalls or the broker dies.
    await run(
      directory,
      signal,
      "pg_basebackup",
      [
        "-D",
        "base",
        "--no-password",
        "--wal-method=stream",
        "--no-slot",
        "--checkpoint=fast",
        "--manifest-checksums=SHA256",
      ],
      {
        PGHOST: scope.serviceId + ".postgres.internal",
        PGHOSTADDR: connection.address,
        PGPORT: String(connection.port),
        PGUSER: "postgres",
        PGPASSFILE: passfile,
        PGCONNECT_TIMEOUT: "5",
        PGSSLMODE: "verify-full",
        PGSSLROOTCERT: connection.caFile,
        PGGSSENCMODE: "disable",
      },
    );
  } finally {
    await rm(passfile, { force: true });
  }
  await run(directory, signal, "tar", [
    "-czf",
    "base.tar.gz",
    "-C",
    "base",
    ".",
  ]);
  await rm(join(directory, "base"), { recursive: true });
  return join(directory, "base.tar.gz");
}

// Always verify the bytes read back from private storage, including WAL.
// Never extract an unauthenticated or incomplete archive.
export async function readPhysicalBackup(
  directory: string,
  store: Store,
  scope: ArchiveIdentity,
  manifest: PostgresArchive,
  systemId: string,
  signal: AbortSignal,
) {
  const archive = join(directory, "received.tar.gz");
  await store.read(scope, manifest, archive);
  const data = join(directory, "verified");
  await mkdir(data, { mode: 0o700 });
  await run(directory, signal, "tar", ["-xzf", archive, "-C", data]);
  await run(directory, signal, "pg_verifybackup", ["--exit-on-error", data]);
  // The first field of ControlFileData is the cluster system identifier.
  // The supported image and host are pinned to little-endian x86_64.
  const control = await open(join(data, "global", "pg_control"), "r");
  try {
    const bytes = Buffer.alloc(8);
    const { bytesRead } = await control.read(bytes);
    if (bytesRead !== 8 || bytes.readBigUInt64LE().toString() !== systemId)
      throw new Error("Wrong PostgreSQL cluster");
  } finally {
    await control.close();
  }
  return data;
}
