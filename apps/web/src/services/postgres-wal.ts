import "server-only";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import type { Client } from "pg";
import type { WalAnchor, WalBatch, WalStream } from "@repo/database/schema";
import { run } from "./postgres-physical";

const segmentBytes = 16 * 1024 * 1024;
const maxSegments = 32;
const range = Schema.Struct({
  Timeline: Schema.Int,
  "End-LSN": Schema.String.check(
    Schema.isPattern(/^[A-F0-9]{1,8}\/[A-F0-9]{1,8}$/),
  ),
});
const decodeManifest = Schema.decodeUnknownSync(
  Schema.Struct({ "WAL-Ranges": Schema.Tuple([range]) }),
);

export class WalGap extends Error {}

function filename(timeline: number, segment: number) {
  const hex = (n: number) => n.toString(16).padStart(8, "0").toUpperCase();
  return hex(timeline) + hex(Math.floor(segment / 256)) + hex(segment % 256);
}

// A streamed physical backup contains the whole segment holding its end
// record. pg_basebackup switches segments before reporting completion.
export async function baseAnchor(
  data: string,
  monitor: Client,
  systemId: string,
): Promise<WalAnchor> {
  const manifest = decodeManifest(
    JSON.parse(await readFile(join(data, "backup_manifest"), "utf8")),
  );
  const [end] = manifest["WAL-Ranges"];
  const [high, low] = end["End-LSN"].split("/");
  const first =
    parseInt(high!, 16) * 256 + Math.ceil(parseInt(low!, 16) / segmentBytes);
  const timeline = end.Timeline;
  const result =
    await monitor.query(`SELECT ceil(extract(epoch from clock_timestamp())*1000)::text AS instant,
    pg_size_bytes(current_setting('wal_segment_size'))::int AS size`);
  if (result.rows[0].size !== segmentBytes) throw new WalGap();
  const anchor = {
    first,
    timeline,
    systemId,
    from: Number(result.rows[0].instant),
  };
  await validateSegment(join(data, "pg_wal"), anchor, first - 1);
  return anchor;
}

async function validateSegment(
  directory: string,
  stream: WalStream,
  segment: number,
) {
  const file = await open(
    join(directory, filename(stream.timeline, segment)),
    "r",
  );
  try {
    const header = Buffer.alloc(40);
    const { bytesRead } = await file.read(header);
    // XLogLongPageHeaderData on the pinned x86_64 PostgreSQL image.
    if (
      bytesRead !== 40 ||
      (await file.stat()).size !== segmentBytes ||
      header.readUInt32LE(4) !== stream.timeline ||
      header.readBigUInt64LE(8) !== BigInt(segment) * BigInt(segmentBytes) ||
      header.readBigUInt64LE(24).toString() !== stream.systemId ||
      header.readUInt32LE(32) !== segmentBytes ||
      header.readUInt32LE(36) !== 8192
    )
      throw new WalGap();
  } finally {
    await file.close();
  }
}

async function readSegment(
  monitor: Client,
  directory: string,
  name: string,
  signal: AbortSignal,
) {
  const file = await open(join(directory, name), "wx", 0o600);
  try {
    for (let offset = 0; offset < segmentBytes; offset += 1024 * 1024) {
      signal.throwIfAborted();
      const { rows } = await monitor.query<{ data: Buffer }>({
        text: "SELECT pg_catalog.pg_read_binary_file($1,$2,1048576,true) AS data",
        values: ["pg_wal/" + name, offset],
      });
      const part = rows[0]?.data;
      if (part?.length !== 1024 * 1024) throw new WalGap();
      await file.writeFile(part);
    }
  } finally {
    await file.close();
  }
}

export async function captureWal(
  directory: string,
  monitor: Client,
  volumeId: string,
  stream: WalStream,
  signal: AbortSignal,
) {
  const { first, systemId, timeline } = stream;
  const result = await monitor.query(
    `SELECT system_identifier::text AS id,
    pg_walfile_name(pg_current_wal_insert_lsn()) AS current
    FROM pg_catalog.pg_control_system(), nmt_control.identity
    WHERE volume=$1 AND current_database()='postgres' AND NOT pg_is_in_recovery()
    AND current_setting('synchronous_commit')='on'`,
    [volumeId],
  );
  if (
    result.rows[0]?.id !== systemId ||
    parseInt(result.rows[0].current.slice(0, 8), 16) !== timeline
  )
    throw new WalGap();

  // recovery_target_time needs a later commit to stop replay. A transactional
  // message guarantees a commit record even when the customer is idle.
  const witness =
    await monitor.query(`SELECT floor(extract(epoch from clock_timestamp())*1000)::text AS instant,
    pg_current_xact_id()::text AS xid, pg_logical_emit_message(true,'nmt','history')`);
  const through = Number(witness.rows[0].instant) - 1;
  const xid = Number(BigInt(witness.rows[0].xid) & 0xffffffffn);
  const end = await monitor.query(
    "SELECT pg_walfile_name(pg_switch_wal()) AS name",
  );
  const clock = await monitor.query(
    "SELECT ceil(extract(epoch from clock_timestamp())*1000)::text AS instant",
  );
  const closedAt = Number(clock.rows[0].instant);
  const name = end.rows[0].name;
  const next =
    parseInt(name.slice(8, 16), 16) * 256 + parseInt(name.slice(16), 16) + 1;
  if (
    next <= first ||
    next - first > maxSegments ||
    filename(timeline, next - 1) !== name ||
    closedAt < through
  )
    throw new WalGap();

  const wal = join(directory, "segments");
  await mkdir(wal, { mode: 0o700 });
  for (let segment = first; segment < next; segment++) {
    await readSegment(monitor, wal, filename(timeline, segment), signal);
    await validateSegment(wal, stream, segment);
  }
  const args = ["-p", wal, filename(timeline, first), name];
  const stats = await run(
    directory,
    signal,
    "pg_waldump",
    ["--stats=record", ...args],
    { LC_ALL: "C" },
  );
  // Count record and full-page-image bytes, excluding unused switch padding.
  const total = stats.match(/^Total\s+.*\s(\d+)\s+\[100%\]\s*$/m);
  const changes = Number(total?.[1]);
  const commit = await run(
    directory,
    signal,
    "pg_waldump",
    ["--xid", String(xid), "--rmgr", "Transaction", ...args],
    { LC_ALL: "C" },
  );
  if (
    !Number.isSafeInteger(changes) ||
    changes <= 0 ||
    !commit.includes("desc: COMMIT ")
  )
    throw new WalGap();
  const batch: WalBatch = {
    first,
    systemId,
    timeline,
    next,
    changes,
    through,
    closedAt,
  };
  const archive = join(directory, "wal.tar.gz");
  await run(directory, signal, "tar", ["-czf", archive, "-C", wal, "."]);
  await rm(wal, { recursive: true });
  return { batch, archive };
}

export async function unpackWal(
  directory: string,
  archive: string,
  batch: WalBatch,
  signal: AbortSignal,
  target?: { data: string; first: number },
) {
  const { first, next, timeline } = batch;
  if (next <= first || next - first > maxSegments) throw new WalGap();
  const wal = join(directory, "segments");
  await mkdir(wal, { mode: 0o700 });
  await run(directory, signal, "tar", ["-xzf", archive, "-C", wal]);
  for (let segment = first; segment < next; segment++) {
    await validateSegment(wal, batch, segment);
    if (target && segment >= target.first) {
      const name = filename(timeline, segment);
      await rename(join(wal, name), join(target.data, "pg_wal", name));
    }
  }
  await rm(wal, { recursive: true });
}
