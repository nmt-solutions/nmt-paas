import "server-only";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { database } from "@repo/database";
import { and, eq } from "@repo/database/drizzle-orm";
import {
  ResourceStarts as starts,
  type Execution,
  type PostgresRestore,
  type PostgresUpgrade,
  type PostgresOrigin,
} from "@repo/database/schema";
import {
  backupInProgress,
  backupSubmission,
  historyInventory,
  historySettings,
  inventory,
  recoveryChain,
  type Source,
} from "./postgres-backups";
import { postgresPassword, SecretRoot } from "./scoped-secrets";
import { SecretCustody, SecretError } from "./secret-custody";
import { postgresUpgrade, type PostgresReview } from "./postgres-admission";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];

export function checkingBackup(run: Execution) {
  return (
    run.postgresRestore?.state === "checking" ||
    run.postgresRestore?.state === "capturing"
  );
}

type CredentialScope = Pick<
  Source,
  "ownerId" | "projectId" | "serviceId" | "environmentId"
>;

export async function requireCredentials(
  tx: Tx,
  source: CredentialScope,
  run: Execution,
  root: SecretRoot["Service"],
  custody: SecretCustody["Service"],
) {
  for (const role of ["admin", "consumer"] as const) {
    const value = await postgresPassword(
      tx,
      source,
      run.postgresCredentialVolume ?? run.volumeId,
      role,
      root,
      custody,
    );
    Redacted.value(value).fill(0);
    Redacted.wipeUnsafe(value);
  }
}

// Close independent custody before dispatch. The target must establish
// its own session under its new grant, including after a lost stop reply.
export const authorizeRestore = Effect.fn("authorizePostgresRestore")(
  function* (tx: Tx, source: CredentialScope, run: Execution) {
    const root = yield* SecretRoot;
    const custody = yield* SecretCustody;
    yield* Effect.tryPromise(() =>
      requireCredentials(tx, source, run, root, custody),
    );
  },
  Effect.provide(SecretRoot.layer),
  Effect.provide(SecretCustody.layer),
  Effect.scoped,
);

export async function selectedBackup(
  tx: Tx,
  source: Source,
  plan: string,
  selection: { backupId?: string; instant?: number; digest?: string },
) {
  const view = await inventory(tx, source, plan);
  const { instant } = selection;
  // The broker stops processing source jobs once it accepts a restore.
  // Let work already assigned to this disk finish before replacing it.
  if (backupInProgress(view.items)) throw new SecretError({ status: 409 });
  const history =
    instant === undefined
      ? undefined
      : await historyInventory(tx, source, view);
  const settings = history ?? (await historySettings(tx, source, plan));
  if (settings.row?.requested != null) throw new SecretError({ status: 409 });
  const chain =
    history && instant !== undefined
      ? recoveryChain(view, history, instant)
      : undefined;
  if (instant !== undefined && !chain) throw new SecretError({ status: 409 });
  const id = chain?.base.id ?? selection.backupId;
  const point = view.items.find((item) => item.id === id);
  if (!point) throw new SecretError({ status: 404 });
  if (point.state !== "verified" || !point.manifest || !point.verifiedAt)
    throw new SecretError({ status: 409 });
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        point.id,
        point.requestId,
        point.executionId,
        point.createdAt,
        point.manifest,
        instant,
        chain?.base,
        chain?.rows.map((row) => [
          row.id,
          row.requestId,
          row.executionId,
          row.batch,
          row.manifest,
        ]),
      ]),
    )
    .digest("hex");
  if (selection.digest && digest !== selection.digest)
    throw new SecretError({ status: 409 });
  const capture = view.policy.canCapture
    ? { createdAt: view.usage.now, expiresAt: view.policy.expiresAt }
    : undefined;
  return { point, manifest: point.manifest, digest, chain, capture };
}

export async function requestRestore(
  tx: Tx,
  source: Source,
  plan: string,
  run: Execution,
  input: {
    submissionId: string;
    backupId?: string;
    instant?: number;
    upgrade?: PostgresUpgrade;
  },
) {
  const prior = run.postgresRestore;
  if (prior?.submissionId === input.submissionId) {
    if (
      !isDeepStrictEqual(prior.upgrade, input.upgrade) ||
      prior.instant !== input.instant ||
      (input.backupId &&
        (prior.reviewedBackupId ?? prior.backupId) !== input.backupId)
    )
      throw new SecretError({ status: 409 });
    return { accepted: true };
  }
  if (checkingBackup(run) || run.pending || run.stopRequested)
    throw new SecretError({ status: 409 });
  const { point, digest, capture } = await selectedBackup(
    tx,
    source,
    plan,
    input,
  );
  if (
    input.upgrade &&
    (!capture ||
      (await backupSubmission(tx, source.ownerId, input.submissionId)))
  )
    throw new SecretError({ status: 409 });
  const restore: PostgresRestore = {
    upgrade: input.upgrade,
    reviewedBackupId: input.upgrade ? point.id : undefined,
    submissionId: input.submissionId,
    backupId: point.id,
    instant: input.instant,
    createdAt: point.createdAt,
    digest,
    state: "checking",
  };
  await tx
    .update(starts)
    .set({ execution: { ...run, postgresRestore: restore } })
    .where(
      and(
        eq(starts.ownerId, source.ownerId),
        eq(starts.requestId, source.requestId),
      ),
    );
  return { accepted: true };
}

// Resolve the original disk through the exact detached request. No owner
// input can choose a different service, attachment, or destination path.
export async function detachedSource(
  tx: Tx,
  target: Source,
  origin: PostgresOrigin,
) {
  const [row] = await tx
    .select()
    .from(starts)
    .where(
      and(
        eq(starts.ownerId, target.ownerId),
        eq(starts.projectId, target.projectId),
        eq(starts.environmentId, target.environmentId),
        eq(starts.serviceId, target.serviceId),
        eq(starts.requestId, origin.sourceRequestId),
        eq(starts.workload, "database"),
        eq(starts.state, "released"),
      ),
    );
  const prior = row?.execution;
  if (
    !prior?.cleanupReceipt ||
    prior.state !== "stopped" ||
    prior.postgresStopReason !== "restore" ||
    prior.executionId !== origin.sourceExecutionId ||
    prior.volumeId !== origin.sourceVolumeId ||
    prior.retainedVolumeId !== prior.volumeId ||
    prior.volumeId === target.volumeId ||
    !isDeepStrictEqual(prior.postgresRestore, origin.selection) ||
    prior.postgresRestore?.systemId !== origin.systemId ||
    !row
  )
    throw new SecretError({ status: 409 });
  return { row, prior };
}

export async function restoreSource(
  tx: Tx,
  target: Source,
  origin: PostgresOrigin,
  plan: string,
  approval: PostgresReview | null,
  engine: Execution["postgres"],
) {
  const { row, prior } = await detachedSource(tx, target, origin);
  if (row.plan !== plan) throw new SecretError({ status: 409 });
  const upgrade = origin.selection.upgrade;
  const source = prior.postgres;
  const expected = upgrade?.to ?? source;
  if (
    !approval?.backups ||
    !engine ||
    !source ||
    !expected ||
    engine.image !== expected.image ||
    engine.version !== expected.version ||
    (upgrade && !isDeepStrictEqual(upgrade, postgresUpgrade(approval, source)))
  )
    throw new SecretError({ status: 409 });
  return selectedBackup(
    tx,
    {
      ...target,
      requestId: origin.sourceRequestId,
      executionId: origin.sourceExecutionId,
      volumeId: origin.sourceVolumeId,
    },
    plan,
    origin.selection,
  );
}
