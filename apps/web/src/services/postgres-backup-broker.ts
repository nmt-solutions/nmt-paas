import "server-only";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Redacted from "effect/Redacted";
import type { Client } from "pg";
import { database } from "@repo/database";
import { and, eq } from "@repo/database/drizzle-orm";
import {
  PostgresBackups as backups,
  type Execution,
  type PostgresArchive,
  type WalAnchor,
} from "@repo/database/schema";
import settings from "../config/postgres-backups.json";
import { postgresBackupsEnabled } from "./postgres-admission";
import { processRestore } from "./postgres-restore-broker";
import { checkingBackup } from "./postgres-restore";
import { writer } from "./postgres";
import { baseAnchor } from "./postgres-wal";
import { archiveCycle } from "./postgres-history-broker";
import { inventory, type Backup, type Source } from "./postgres-backups";
import { postgresPassword, SecretRoot } from "./scoped-secrets";
import { SecretCustody } from "./secret-custody";
import {
  privateBackupStore,
  BackupSpaceFull,
  RecoveryKeyUnavailable,
  UnknownUpload,
} from "./backup-objects";
import {
  backupScratch,
  createPhysicalBackup,
  readPhysicalBackup,
  type BackupAttachment,
} from "./postgres-physical";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Inventory = Awaited<ReturnType<typeof inventory>>;
export type Attachment = {
  source: Source;
  image: string;
  grant: string;
  connection: BackupAttachment;
  monitor: Client;
};

// These credentials belong to the private broker process alone.
const storageCredentials = Config.all({
  endpoint: Config.String("POSTGRES_BACKUP_ENDPOINT"),
  accessKeyId: Config.Redacted("POSTGRES_BACKUP_ACCESS_KEY"),
  secret: Config.Redacted("POSTGRES_BACKUP_SECRET"),
  artifactId: Config.Redacted("ARTIFACT_ACCESS_KEY").pipe(
    Config.withDefault(Redacted.make("")),
  ),
  artifactSecret: Config.Redacted("ARTIFACT_SECRET").pipe(
    Config.withDefault(Redacted.make("")),
  ),
});

export async function storeFor(signal: AbortSignal) {
  // Effect's default environment provider snapshots the process. Resolve
  // protected deliveries afresh so a withdrawn key cannot stay in use.
  const provider = ConfigProvider.fromEnv();
  const config = await Effect.runPromise(
    Effect.provideService(
      storageCredentials,
      ConfigProvider.ConfigProvider,
      provider,
    ),
    { signal },
  );
  const secretAccessKey = Redacted.value(config.secret);
  const artifactSecret = Redacted.value(config.artifactSecret);
  if (
    Redacted.value(config.accessKeyId) === Redacted.value(config.artifactId) ||
    secretAccessKey === artifactSecret
  )
    throw new RecoveryKeyUnavailable();
  let keys: Record<string, string>;
  try {
    const recovery = await Effect.runPromise(
      Effect.provideService(
        Config.Redacted("POSTGRES_RECOVERY_KEYS"),
        ConfigProvider.ConfigProvider,
        provider,
      ),
      { signal },
    );
    keys = Schema.decodeUnknownSync(
      Schema.Record(Schema.String, Schema.String),
    )(JSON.parse(Redacted.value(recovery)));
  } catch {
    throw new RecoveryKeyUnavailable();
  }
  for (const value of Object.values(keys)) {
    if (
      [
        process.env.SERVICE_SECRET_KEY,
        process.env.ENV_ENCRYPTION_KEY,
        artifactSecret,
      ].some((root) => root && root.toLowerCase() === value.toLowerCase())
    )
      throw new RecoveryKeyUnavailable();
  }
  return privateBackupStore(
    {
      endpoint: config.endpoint,
      bucket: settings.bucket,
      accessKeyId: Redacted.value(config.accessKeyId),
      secretAccessKey,
    },
    keys,
    signal,
  );
}

// Keep external I/O outside the owner transaction. Fence both the claim
// and the commit against the exact signed writer, including after resize.
export function locked<T>(
  attachment: Attachment,
  operation: (
    tx: Tx,
    view: Inventory,
    run: Execution,
    milliCu: number,
  ) => Promise<T>,
) {
  const { source, image, grant } = attachment;
  return database.transaction(async (tx) => {
    const { run, plan, usage, hardware } = await writer(
      tx,
      source,
      image,
      undefined,
      false,
      true,
    );
    if (
      !postgresBackupsEnabled ||
      run.postgresGrant !== grant ||
      run.volumeId !== source.volumeId ||
      usage?.pressure !== "normal"
    )
      throw new Error("Backup authority expired");
    return operation(
      tx,
      await inventory(tx, source, plan),
      run,
      hardware.milliCu,
    );
  });
}

function match(point: Backup) {
  return and(
    eq(backups.id, point.id),
    eq(backups.state, point.state),
    eq(backups.executionId, point.executionId),
  );
}

function claim(attachment: Attachment) {
  return locked(attachment, async (tx, { items, policy, usage }, run) => {
    if (checkingBackup(run)) return;
    const source = attachment.source;
    for (const item of items) {
      if (item.state !== "queued" && item.state !== "writing") continue;
      if (
        item.state === "writing" ||
        item.executionId !== source.executionId ||
        item.requestId !== source.requestId
      ) {
        // The attachment runs a single sequential loop. A writing claim
        // left by a previous cycle lost its completion. Keep any charge
        // and never transfer the operation to a new writer.
        await tx
          .update(backups)
          .set({ state: "failed", failure: "archive" })
          .where(match(item));
        return;
      }
      const [point] = await tx
        .update(backups)
        .set({ state: "writing" })
        .where(match(item))
        .returning();
      return point;
    }
    const check = items.find((item) => item.state === "checking");
    if (check) return check;

    // Expiry and history pin changes can happen between uploads. Reuse
    // the full readback path even when no new backup fits in the account.
    const replacement = policy.recheckForExpiry(items);
    if (replacement) {
      const [point] = await tx
        .update(backups)
        .set({ state: "checking" })
        .where(and(eq(backups.id, replacement), eq(backups.state, "verified")))
        .returning();
      return point;
    }

    const scheduled = items.find(
      (item) => item.kind === "scheduled" && item.verifiedAt,
    );
    const attempt = items.find((item) => item.kind === "scheduled");
    if (
      !policy.canCapture ||
      !policy.due(scheduled?.createdAt) ||
      (attempt && usage.now - attempt.createdAt < 60_000)
    )
      return;
    const [point] = await tx
      .insert(backups)
      .values({
        ...source,
        kind: "scheduled",
        state: "writing",
        createdAt: usage.now,
        expiresAt: policy.expiresAt,
      })
      .returning();
    return point;
  });
}

function reserve(
  attachment: Attachment,
  point: Backup,
  manifest: PostgresArchive,
) {
  return locked(attachment, async (tx, { policy, usage }) => {
    if (
      !policy.canStore(manifest.bytes) ||
      (point.kind === "manual" && usage.snapshots > policy.slots)
    )
      throw new BackupSpaceFull();
    const [saved] = await tx
      .update(backups)
      .set({ manifest, bytes: manifest.bytes })
      .where(match(point))
      .returning();
    if (!saved) throw new Error("Lost backup claim");
  });
}

export async function systemIdentifier(attachment: Attachment) {
  const result = await attachment.monitor.query<{ id: string }>(
    "SELECT system_identifier::text AS id FROM pg_catalog.pg_control_system(), nmt_control.identity WHERE volume=$1",
    [attachment.source.volumeId],
  );
  if (result.rowCount !== 1) throw new Error("Missing volume");
  return result.rows[0]!.id;
}

async function verify(
  attachment: Attachment,
  point: Backup,
  directory: string,
  manifest: PostgresArchive,
  signal: AbortSignal,
) {
  const systemId = await systemIdentifier(attachment);
  return readPhysicalBackup(
    directory,
    await storeFor(signal),
    point,
    manifest,
    systemId,
    signal,
  );
}

// Private broker boundary. The caller receives a checked, offline copy
// for this scope only. Starting a replacement is a separate admission.
export async function inspectPostgresBackup<T>(
  attachment: Attachment,
  id: string,
  signal: AbortSignal,
  inspect: (data: string) => Promise<T>,
) {
  const lookup = () =>
    locked(attachment, async (_tx, { items }) => {
      const point = items.find((item) => item.id === id);
      if (
        !point?.manifest ||
        (point.state !== "verified" && point.state !== "checking")
      )
        throw new Error("Backup unavailable");
      return { point, manifest: point.manifest };
    });
  const { point, manifest } = await lookup();
  return backupScratch(attachment.connection.scratch, async (directory) => {
    const data = await verify(
      attachment,
      point,
      directory,
      manifest,
      signal,
    ).catch(async (error) => {
      // A history check is also evidence about its prerequisite. Withdraw
      // the base under the same fence, even if the WAL is still readable.
      if (point.state === "verified" && !signal.aborted) {
        await locked(attachment, async (tx) => {
          await tx
            .update(backups)
            .set({ state: "unavailable", failure: "archive" })
            .where(match(point));
        });
      }
      throw error;
    });
    const latest = await lookup();
    if (latest.manifest.sha256 !== manifest.sha256)
      throw new Error("Backup changed");
    signal.throwIfAborted();
    return inspect(data);
  });
}

// Close independent custody as soon as the audited credential is issued.
const backupCredential = Effect.fn("postgresBackupCredential")(
  function* (attachment: Attachment, point: Backup) {
    const root = yield* SecretRoot;
    const custody = yield* SecretCustody;
    const { source } = attachment;
    return yield* Effect.tryPromise(() =>
      locked(attachment, async (tx, { items }, run) => {
        if (
          !items.some((row) => row.id === point.id && row.state === "writing")
        )
          throw new Error("Stale backup");
        return postgresPassword(
          tx,
          source,
          run.postgresCredentialVolume ?? source.volumeId,
          "admin",
          root,
          custody,
        );
      }),
    );
  },
  Effect.provide(SecretRoot.layer),
  Effect.provide(SecretCustody.layer),
);

const writeBase = Effect.fn("writePostgresBase")(function* (
  attachment: Attachment,
  point: Backup,
) {
  const { connection } = attachment;
  const secret = yield* Effect.acquireRelease(
    backupCredential(attachment, point),
    (value) =>
      Effect.sync(() => {
        Redacted.value(value).fill(0);
        Redacted.wipeUnsafe(value);
      }),
  );
  return yield* Effect.tryPromise({
    try: (signal) =>
      backupScratch(connection.scratch, async (directory) => {
        const store = await storeFor(signal);
        const file = await createPhysicalBackup(
          directory,
          connection,
          point,
          Redacted.value(secret),
          signal,
        );
        const manifest = await store.publish(
          point,
          file,
          settings.keyVersion,
          (value) => reserve(attachment, point, value),
        );
        const data = await verify(
          attachment,
          point,
          directory,
          manifest,
          signal,
        );
        if (point.kind === "scheduled") {
          return baseAnchor(
            data,
            attachment.monitor,
            await systemIdentifier(attachment),
          );
        }
      }),
    catch: (error) => {
      if (error instanceof UnknownUpload) return "uncertain" as const;
      return error instanceof BackupSpaceFull
        ? ("space" as const)
        : ("archive" as const);
    },
  });
}, Effect.scoped);

async function publish(
  attachment: Attachment,
  point: Backup,
  anchor?: WalAnchor,
) {
  return locked(attachment, async (tx, { items, policy, usage }, run) => {
    const current = items.find((item) => item.id === point.id);
    if (!current?.manifest || current.state !== point.state)
      throw new Error("Stale publication");
    if (
      point.state === "writing" &&
      (usage.bytes > policy.limit ||
        (point.kind === "manual" && usage.snapshots > policy.slots))
    )
      throw new BackupSpaceFull();
    await tx
      .update(backups)
      .set({ state: "verified", verifiedAt: usage.now, failure: null, anchor })
      .where(match(point));
    // A newly verified, independent base carries all its required WAL.
    // Withdraw only older, unpinned points after the replacement commits.
    const expired: Backup[] = [];
    for (const item of items) {
      if (checkingBackup(run) && item.id === run.postgresRestore?.backupId)
        continue;
      if (item.state === "removing" && item.createdAt < point.createdAt) {
        expired.push(item);
        continue;
      }
      if (
        (item.state === "verified" || item.state === "unavailable") &&
        policy.canExpire(item, item.createdAt < point.createdAt)
      ) {
        const [removed] = await tx
          .update(backups)
          .set({ state: "removing" })
          .where(and(match(item), eq(backups.pinned, false)))
          .returning();
        if (removed) expired.push(removed);
      }
    }
    return expired;
  });
}

// Never release a reservation on an uncertain deletion. A failed write has
// no published restore point, and its random object namespace is not reused.
async function cleanup(
  attachment: Attachment,
  point: Backup,
  signal: AbortSignal,
) {
  if (!point.manifest || point.pinned) return;
  const manifest = point.manifest;
  await locked(attachment, async (_tx, { items }) => {
    if (
      !items.some(
        (item) =>
          item.id === point.id && item.state === point.state && !item.pinned,
      )
    )
      throw new Error("Stale cleanup");
  });
  const store = await storeFor(signal);
  await store.remove(point, manifest);
  await locked(attachment, async (tx) => {
    await tx
      .update(backups)
      .set({
        state: point.state === "removing" ? "expired" : "failed",
        bytes: 0,
      })
      .where(match(point));
  });
}

const transfer = Effect.fn("transferPostgresBackup")(function* (
  attachment: Attachment,
  point: Backup,
) {
  const work =
    point.state === "checking"
      ? Effect.tryPromise((signal) =>
          inspectPostgresBackup(
            attachment,
            point.id,
            signal,
            async () => undefined,
          ),
        )
      : writeBase(attachment, point);
  const expired = yield* work.pipe(
    Effect.andThen((anchor) =>
      Effect.tryPromise({
        try: () => publish(attachment, point, anchor),
        catch: (error) =>
          error instanceof BackupSpaceFull ? "space" : "archive",
      }),
    ),
    Effect.catch((error) =>
      Effect.tryPromise(() =>
        locked(attachment, async (tx) => {
          const [failed] = await tx
            .update(backups)
            .set({
              state: point.state === "checking" ? "unavailable" : "failed",
              failure: error === "space" ? "space" : "archive",
            })
            .where(match(point))
            .returning();
          // A late PUT can outlive a timed-out request and race DELETE.
          // Keep the charge until an operator reconciles that namespace.
          return failed?.state === "failed" && error !== "uncertain"
            ? [failed]
            : [];
        }),
      ),
    ),
  );
  for (const item of expired) {
    yield* Effect.tryPromise((signal) =>
      cleanup(attachment, item, signal),
    ).pipe(Effect.ignore);
  }
});

// An upgrade copy is a policy-retained automatic base. Use the ordinary
// encrypted transfer, shared byte reservation and uncertain upload handling.
export const captureUpgrade = Effect.fn("capturePostgresUpgrade")(function* (
  attachment: Attachment,
  submissionId: string,
) {
  const point = yield* Effect.tryPromise(() =>
    locked(attachment, async (_tx, view, run) => {
      const choice = run.postgresRestore;
      if (
        choice?.state !== "capturing" ||
        !choice.upgrade ||
        choice.submissionId !== submissionId ||
        !view.policy.canCapture
      )
        throw new Error("Upgrade capture unavailable");
      const reserved = view.items.find(
        (item) =>
          item.submissionId === submissionId &&
          item.kind === "scheduled" &&
          item.state === "writing" &&
          item.requestId === attachment.source.requestId &&
          item.executionId === attachment.source.executionId,
      );
      if (!reserved) throw new Error("Missing backup reservation");
      return reserved;
    }),
  );
  yield* transfer(attachment, point);
  return point.id;
});

const cycle = Effect.fn("postgresBackupCycle")(function* (
  attachment: Attachment,
) {
  const point = yield* Effect.tryPromise(() => claim(attachment));
  if (point) yield* transfer(attachment, point);
});

// One serialized loop in the private writer lifetime. Object transfer must
// never block the storage guard, admission heartbeat or idle stop.
export const monitorBackups = Effect.fn("monitorPostgresBackups")(function* (
  attachment: Attachment,
) {
  yield* Effect.forever(
    Effect.gen(function* () {
      yield* Effect.sleep("2 seconds");
      const restoring = yield* processRestore(attachment).pipe(
        Effect.catch(() => Effect.succeed(true)),
      );
      if (restoring) return;
      yield* cycle(attachment).pipe(Effect.ignore);
      yield* archiveCycle(attachment).pipe(Effect.ignore);
    }),
  );
});
