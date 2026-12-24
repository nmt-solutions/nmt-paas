import "server-only";
import * as Schema from "effect/Schema";
import { serialize } from "@nmt/jobs";
import { waitSeconds } from "@nmt/jobs/contract";
import type { database } from "@repo/database";
import { and, desc, eq, sql } from "@repo/database/drizzle-orm";
import {
  TaskCheckpoints as checkpoints,
  type TaskRuns,
} from "@repo/database/schema";
import { ProjectUnavailable } from "./project-definitions";
import { checkQueue } from "./task-submission";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Run = typeof TaskRuns.$inferSelect;

function forRun(run: Pick<Run, "ownerId" | "runId">) {
  return and(
    eq(checkpoints.ownerId, run.ownerId),
    eq(checkpoints.runId, run.runId),
  );
}

export async function latestCheckpoint(
  tx: Tx,
  run: Pick<Run, "ownerId" | "runId">,
) {
  const [saved] = await tx
    .select({
      number: checkpoints.number,
      executionId: checkpoints.executionId,
      generation: checkpoints.generation,
      bytes: sql<number>`octet_length(${checkpoints.progress})`,
      resumeAt: checkpoints.resumeAt,
      waits: sql<number>`count(*) over ()`.mapWith(Number),
      due: sql<boolean>`${checkpoints.resumeAt} <= clock_timestamp()`,
    })
    .from(checkpoints)
    .where(forRun(run))
    .orderBy(desc(checkpoints.number))
    .limit(1);
  return saved;
}

// Keep progress out of scheduling and cleanup queries. Only a fresh
// assignment needs the JSON, including on a retry after a resumed failure.
export async function guestProgress(tx: Tx, run: Run, limit: number) {
  const [saved] = await tx
    .select({ progress: checkpoints.progress })
    .from(checkpoints)
    .where(forRun(run))
    .orderBy(desc(checkpoints.number))
    .limit(1);
  return saved ? decodeProgress(saved.progress, limit) : undefined;
}

// Require the compact, lossless JSON that the SDK would have produced.
function decodeProgress(progress: string, limit: number) {
  if (Buffer.byteLength(progress) > limit) throw new ProjectUnavailable();
  const value: unknown = JSON.parse(progress);
  if (serialize(value, limit) !== progress) throw new ProjectUnavailable();
  return value;
}

// The caller holds the account lock. Count retained data across projects
// until collection, including a published image only once per digest.
async function checkCheckpointStorage(
  tx: Tx,
  ownerId: string,
  bytes: number,
  limit: number,
) {
  const usage = await tx.execute<{ available: boolean }>(sql`
    WITH images AS (
      SELECT max((release #>> '{provenance,receipt,bytes}')::bigint) AS bytes
      FROM "ResourceStarts"
      WHERE "ownerId"=${ownerId} AND workload='build'
        AND release #>> '{provenance,outcome}'='published'
      GROUP BY release #>> '{provenance,receipt,image}'
    )
    SELECT coalesce((SELECT sum(bytes) FROM images),0)
      + coalesce((SELECT sum("payloadBytes") FROM "TaskRuns"
          WHERE "ownerId"=${ownerId} AND payload IS NOT NULL),0)
      + coalesce((SELECT sum(octet_length(payload)) FROM "TaskSchedules" WHERE "ownerId"=${ownerId}),0)
      + coalesce((SELECT sum(octet_length(result)) FROM "TaskResults" WHERE "ownerId"=${ownerId}),0)
      + coalesce((SELECT sum(octet_length(progress)) FROM "TaskCheckpoints" WHERE "ownerId"=${ownerId}),0)
      + ${bytes}::bigint <= ${limit}::bigint AS available
  `);
  if (!usage.rows[0]?.available) throw new ProjectUnavailable();
}

export async function saveCheckpoint(
  tx: Tx,
  run: Run,
  attempt: { number: number },
  execution: { executionId: string; generation: number },
  output: string,
  maxCheckpointBytes: number,
) {
  const match = /^wait:([1-9][0-9]{0,5}):/.exec(output);
  if (!match) throw new ProjectUnavailable();
  const seconds = Schema.decodeUnknownSync(waitSeconds)(Number(match[1]));
  const progress = output.slice(match[0].length);
  decodeProgress(progress, maxCheckpointBytes);
  const terms = await checkQueue(tx, run.ownerId, run.payloadBytes, run.runId);
  const previous = await latestCheckpoint(tx, run);
  if ((previous?.waits ?? 0) >= Math.min(run.waitLimit, terms.maxWaitsPerRun))
    throw new ProjectUnavailable();
  await checkCheckpointStorage(
    tx,
    run.ownerId,
    Buffer.byteLength(progress),
    terms.maxArtifactAndTaskObjectBytes,
  );
  const [saved] = await tx
    .insert(checkpoints)
    .values({
      ownerId: run.ownerId,
      runId: run.runId,
      number: attempt.number,
      executionId: execution.executionId,
      generation: execution.generation,
      resumeAt: sql`clock_timestamp() + ${seconds} * interval '1 second'`,
      progress,
    })
    .returning({ resumeAt: checkpoints.resumeAt });
  if (!saved || saved.resumeAt >= run.deadline) throw new ProjectUnavailable();
}
