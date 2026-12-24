import "server-only";
import { lstat, open, readFile, realpath, unlink } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import {
  buildGrant,
  type ExecutionCommand,
} from "@repo/api-sdk/node-execution";
import { database } from "@repo/database";
import { and, eq, inArray, sql } from "@repo/database/drizzle-orm";
import {
  PostgresBackups,
  PostgresWal,
  ResourceStarts as starts,
  type Execution,
} from "@repo/database/schema";
import { PostgresAdmission } from "./postgres-admission";
import { storeFor } from "./postgres-backup-broker";
import { retainedDisks, archiveInventory } from "./postgres-retention";
import { DefinitionUnavailable } from "./project-definitions";

type Deletion = NonNullable<Execution["postgresDeletion"]>;
type Removal = { volumeId: string; grant: string; revision: string };

// This capability belongs only to the private storage broker. Supply the
// journaled last start, never a start reconstructed from a console request.
// Hold the exclusive detach fence until the broker returns.
export type DetachedPostgresVolume = {
  writer: ExecutionCommand;
  verify: () => Promise<void>;
  remove: (target: Removal) => Promise<Removal>;
};

async function fileIdentity(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
  }
}

// On the Linux broker, persist the intent's directory entry before unlink
// and the unlink itself before returning a receipt.
async function syncDirectory(root: string) {
  if (process.platform !== "linux") return;
  const directory = await open(root, "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

// The private broker owns this canonical, non-guest directory. It records
// the backing file identity at attachment and holds the volume lock across
// unmount, device release, removal and confirmation. No recursive removal.
export function detachedPostgresFile(
  writer: ExecutionCommand,
  root: string,
  identity: { dev: bigint; ino: bigint },
): DetachedPostgresVolume {
  const grant = buildGrant(writer);
  const disk = join(root, writer.volumeId + ".disk");
  const journal = join(root, writer.volumeId + ".retired");
  const matches = (file: Awaited<ReturnType<typeof fileIdentity>>) =>
    file?.isFile() &&
    file.nlink === 1n &&
    file.dev === identity.dev &&
    file.ino === identity.ino;
  return {
    writer,
    async verify() {
      if (root !== (await realpath(root)) || !matches(await fileIdentity(disk)))
        throw new DefinitionUnavailable();
    },
    async remove(target) {
      if (
        target.grant !== grant ||
        target.volumeId !== writer.volumeId ||
        root !== (await realpath(root))
      )
        throw new DefinitionUnavailable();
      const record = JSON.stringify([
        grant,
        target.revision,
        String(identity.dev),
        String(identity.ino),
      ]);
      const prior = await fileIdentity(journal);
      if (prior) {
        if (
          !prior.isFile() ||
          prior.nlink !== 1n ||
          (await readFile(journal, "utf8")) !== record
        )
          throw new DefinitionUnavailable();
      } else {
        if (!matches(await fileIdentity(disk)))
          throw new DefinitionUnavailable();
        // A retry can accept absence only after this exact durable intent.
        const intent = await open(journal, "wx", 0o600);
        try {
          await intent.writeFile(record);
          await intent.sync();
        } finally {
          await intent.close();
        }
      }
      const file = await fileIdentity(disk);
      if (file) {
        if (!matches(file)) throw new DefinitionUnavailable();
        await syncDirectory(root);
        await unlink(disk);
      }
      await syncDirectory(root);
      if (await fileIdentity(disk)) throw new DefinitionUnavailable();
      return target;
    },
  };
}

async function deletionStep(
  writer: ExecutionCommand,
  result?: { operation: Deletion; removed: boolean },
) {
  const { ownerId, requestId, volumeId } = writer;
  const key = and(eq(starts.ownerId, ownerId), eq(starts.requestId, requestId));
  return database.transaction(async (tx) => {
    const disks = await retainedDisks(tx, ownerId, writer);
    const disk = disks.find((item) => item.run.volumeId === volumeId);
    const operation = disk?.run.postgresDeletion;
    if (
      !disk?.eligible ||
      operation?.state !== "pending" ||
      disk.row.requestId !== requestId ||
      disk.row.nodeId !== writer.nodeId ||
      disk.run.executionId !== writer.executionId ||
      disk.run.generation !== writer.generation ||
      disk.run.postgresGrant !== buildGrant(writer) ||
      (result && !isDeepStrictEqual(result.operation, operation))
    )
      return;

    const { archive, row, run, writers } = disk;
    const object = archive.objects[0];
    if (!result) return { operation, object };

    if (!result.removed) {
      operation.state = "retry";
    } else if (object) {
      // Commit a single confirmed namespace and its accounting together.
      // A lost reply leaves this exact manifest available for an idempotent retry.
      if (object.kind === "wal") {
        await tx.delete(PostgresWal).where(eq(PostgresWal.id, object.id));
      } else {
        await tx
          .update(PostgresBackups)
          .set({ state: "expired", bytes: 0, pinned: false })
          .where(eq(PostgresBackups.id, object.id));
      }
      const remaining = await archiveInventory(tx, row, writers);
      operation.remaining = remaining.revision;
    } else {
      // All previous attachments preserve their signed receipt for audit,
      // but none of them still represents an occupied disk.
      await tx
        .update(starts)
        .set({
          execution: sql`jsonb_set(${starts.execution},'{postgresDataRemoved}','true')`,
        })
        .where(
          and(
            eq(starts.ownerId, ownerId),
            inArray(
              starts.requestId,
              writers.map((item) => item.requestId),
            ),
          ),
        );
      run.postgresDataRemoved = true;
      operation.state = "deleted";
    }
    await tx
      .update(starts)
      .set({ execution: { ...run, postgresDeletion: operation } })
      .where(key);
  });
}

// Run from the private broker's detached-volume reconciliation loop, also
// after process restart. The console never receives storage credentials.
// One pass performs at most one bounded archive or disk operation.
export const processPostgresDeletion = Effect.fn("processPostgresDeletion")(
  function* (volume: DetachedPostgresVolume) {
    const approval = yield* PostgresAdmission;
    const { writer } = volume;
    if (!approval || writer.action !== "start" || !writer.postgres) return;
    return yield* Effect.tryPromise({
      try: async (signal) => {
        const [pending] = await database
          .select({ id: starts.requestId })
          .from(starts)
          .where(
            and(
              eq(starts.ownerId, writer.ownerId),
              eq(starts.requestId, writer.requestId),
              sql`${starts.execution}->'postgresDeletion'->>'state'='pending'`,
            ),
          );
        if (!pending) return;
        const next = await deletionStep(writer);
        if (!next) return;
        const { object, operation } = next;
        let removed = false;
        try {
          if (object) {
            if (!approval.backups || !object.manifest?.keyCheck)
              throw new DefinitionUnavailable();
            await volume.verify();
            const store = await storeFor(signal);
            store.requireKey(object, object.manifest);
            await store.remove(object, object.manifest);
            removed = true;
          } else {
            const target = {
              volumeId: writer.volumeId,
              grant: buildGrant(writer),
              revision: operation.revision,
            };
            const receipt = await volume.remove({ ...target });
            removed = isDeepStrictEqual(target, receipt);
          }
        } finally {
          await deletionStep(writer, { operation, removed });
        }
      },
      catch: () => new DefinitionUnavailable(),
    });
  },
);
