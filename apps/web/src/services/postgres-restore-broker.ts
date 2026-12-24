import "server-only";
import * as Effect from "effect/Effect";
import { cp, mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { database } from "@repo/database";
import { and, eq } from "@repo/database/drizzle-orm";
import { ResourceStarts as starts } from "@repo/database/schema";
import {
  buildGrant,
  type ExecutionCommand,
} from "@repo/api-sdk/node-execution";
import { RecoveryKeyUnavailable } from "./backup-objects";
import { restorePostgres } from "./bounded-executions";
import { writer } from "./postgres";
import { PostgresAdmission } from "./postgres-admission";
import {
  inspectPostgresBackup,
  locked,
  storeFor,
  systemIdentifier,
  type Attachment,
} from "./postgres-backup-broker";
import { inspectPostgresTime, readBatch } from "./postgres-history-broker";
import { backupScratch, readPhysicalBackup } from "./postgres-physical";
import {
  requireCredentials,
  restoreSource,
  selectedBackup,
} from "./postgres-restore";
import { mountedPostgresVolume, type PostgresVolume } from "./postgres-storage";
import { SecretRoot } from "./scoped-secrets";
import { SecretCustody, SecretError } from "./secret-custody";

async function requireKeys(
  selected: Awaited<ReturnType<typeof selectedBackup>>,
  signal: AbortSignal,
) {
  const store = await storeFor(signal);
  store.requireKey(selected.point, selected.manifest);
  for (const batch of selected.chain?.rows ?? []) {
    store.requireKey({ ...batch, kind: "wal" }, batch.manifest);
  }
  return store;
}

// The writer's private backup loop owns preflight. Its request survives
// a closed browser. No archive or recovery credential passes through Next.
export const processRestore = Effect.fn("processPostgresRestore")(function* (
  attachment: Attachment,
) {
  const { source, grant } = attachment;
  const { run, milliCu } = yield* Effect.tryPromise(() =>
    locked(attachment, async (_tx, _view, run, milliCu) => ({ run, milliCu })),
  );
  const choice = run.postgresRestore;
  if (choice?.state !== "checking") return false;
  const verify = Effect.tryPromise({
    try: async (signal) => {
      const selected = await locked(attachment, (tx, view) =>
        selectedBackup(tx, source, view.plan, choice),
      );
      await requireKeys(selected, signal);
      if (choice.instant !== undefined) {
        await inspectPostgresTime(attachment, choice.instant, signal);
      } else {
        await inspectPostgresBackup(
          attachment,
          choice.backupId,
          signal,
          async () => undefined,
        );
      }
      const systemId = await systemIdentifier(attachment);
      await requireKeys(selected, signal);
      return systemId;
    },
    catch: (error) =>
      error instanceof RecoveryKeyUnavailable
        ? ("key" as const)
        : ("unavailable" as const),
  });
  const handoff = Effect.gen(function* () {
    const systemId = yield* verify;
    yield* restorePostgres(source, run, milliCu, {
      grant,
      submissionId: choice.submissionId,
      systemId,
    }).pipe(
      Effect.mapError((error) =>
        error._tag === "ResizeUnavailable" || error._tag === "SizeUnavailable"
          ? ("capacity" as const)
          : ("unavailable" as const),
      ),
      // Detaching this writer ends its monitor. Finish the already committed
      // handoff and receipt reconciliation independently of that signal.
      Effect.uninterruptible,
    );
  });
  yield* handoff.pipe(
    Effect.catch((error) =>
      Effect.tryPromise(() =>
        locked(attachment, async (tx, _view, current) => {
          if (
            current.postgresRestore?.state !== "checking" ||
            current.postgresRestore.submissionId !== choice.submissionId
          )
            return;
          const state =
            error === "capacity" || error === "key" ? error : "unavailable";
          await tx
            .update(starts)
            .set({
              execution: { ...current, postgresRestore: { ...choice, state } },
            })
            .where(
              and(
                eq(starts.ownerId, source.ownerId),
                eq(starts.requestId, source.requestId),
              ),
            );
        }),
      ),
    ),
  );
  return true;
});

// Only the private attachment adapter can supply the exclusive empty target.
// Require the exact start grant both before fetching and before installation.
// Existing PGDATA (including a partial prior attempt) is never overwritten.
export const stagePostgresRestore = Effect.fn("stagePostgresRestore")(
  function* (
    command: ExecutionCommand,
    scratch: string,
    volume: PostgresVolume & { data: string } = mountedPostgresVolume(command),
  ) {
    const approval = yield* PostgresAdmission;
    if (
      !approval?.backups ||
      command.action !== "start" ||
      command.workload !== "database" ||
      command.postgres?.image !== approval.image ||
      command.postgres.initialize ||
      command.volumeId !== volume.volumeId
    )
      return yield* new SecretError({ status: 404 });
    const root = yield* SecretRoot;
    const custody = yield* SecretCustody;
    return yield* Effect.tryPromise({
      try: async (signal) => {
        const grant = buildGrant(command);
        const resolve = (installed?: string) =>
          database.transaction(async (tx) => {
            const { key, run, plan } = await writer(
              tx,
              command,
              approval.image,
              grant,
              false,
              true,
            );
            const origin = run.postgresOrigin;
            if (
              !origin ||
              run.postgresStaged ||
              run.volumeId !== volume.volumeId
            )
              throw new SecretError({ status: 404 });
            const source = await restoreSource(tx, command, origin, plan);
            await requireCredentials(tx, command, run, root, custody);
            if (installed) {
              if (source.digest !== installed)
                throw new SecretError({ status: 409 });
              // A partially copied directory can never satisfy readiness.
              await tx
                .update(starts)
                .set({
                  execution: { ...run, postgresStaged: installed },
                })
                .where(key);
            }
            return { ...source, origin };
          });
        const selected = await resolve();
        const { point, manifest, origin, chain } = selected;
        await volume.usedBytes();
        await backupScratch(scratch, async (directory) => {
          const store = await requireKeys(selected, signal);
          const data = await readPhysicalBackup(
            directory,
            store,
            point,
            manifest,
            origin.systemId,
            signal,
          );
          if (chain) {
            for (const row of chain.rows) {
              await readBatch(scratch, row, signal, {
                data,
                first: chain.base.first,
              });
            }
          }
          const latest = await resolve();
          if (
            latest.digest !== origin.selection.digest ||
            latest.origin.systemId !== origin.systemId
          )
            throw new SecretError({ status: 409 });
          await requireKeys(latest, signal);
          signal.throwIfAborted();
          // Reconfirm the signed volume's owner and mount after external I/O.
          await volume.usedBytes();
          await mkdir(volume.data, { mode: 0o700 });
          // The broker installs current HBA, tuning and endpoint material
          // independently. Never restore network or TLS policy from a base.
          const excluded = new Set([
            "postgresql.auto.conf",
            "postgresql.conf",
            "pg_hba.conf",
            "pg_ident.conf",
            "server.crt",
            "server.key",
          ]);
          for (const entry of await readdir(data)) {
            if (excluded.has(entry)) continue;
            signal.throwIfAborted();
            await cp(join(data, entry), join(volume.data, entry), {
              recursive: true,
              force: false,
              errorOnExist: true,
            });
          }
          if (chain && origin.selection.instant !== undefined) {
            const utc = new Date(origin.selection.instant)
              .toISOString()
              .replace("T", " ")
              .replace("Z", "+00");
            await writeFile(
              join(volume.data, "postgresql.auto.conf"),
              `
restore_command = 'exit 1'
recovery_target_timeline = '${chain.base.timeline}'
recovery_target_time = '${utc}'
recovery_target_inclusive = on
recovery_target_action = 'promote'
hot_standby = off
`,
              { flag: "wx", mode: 0o600 },
            );
            await writeFile(join(volume.data, "recovery.signal"), "", {
              flag: "wx",
              mode: 0o600,
            });
          }
          await requireKeys(latest, signal);
          signal.throwIfAborted();
          await volume.usedBytes();
          await resolve(latest.digest);
        });
      },
      catch: () => new SecretError({ status: 409 }),
    });
  },
  Effect.provide(SecretRoot.layer),
  Effect.provide(SecretCustody.layer),
  Effect.scoped,
);
