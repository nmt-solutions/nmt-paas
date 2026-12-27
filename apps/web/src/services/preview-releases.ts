import "server-only";
import { randomUUID } from "node:crypto";
import { database } from "@repo/database";
import { sql } from "@repo/database/drizzle-orm";
import * as Schema from "effect/Schema";

const name = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,39}$/));
const source = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const uuid = Schema.String.check(Schema.isUUID(4));
const id = Schema.Int.check(Schema.isGreaterThan(0));
const fields = { name, source, version: uuid, stamp: Schema.Int };
export const command = Schema.Struct({
  ...fields,
  action: Schema.Literals(["deploy", "stop"]),
});
export const review = Schema.Struct({
  ...fields,
  action: Schema.Literal("review"),
  deploymentId: id,
  verdict: Schema.Literals(["passed", "failed"]),
});
export const report = Schema.Struct({
  name,
  source,
  port: Schema.Int.check(Schema.isBetween({ minimum: 18100, maximum: 18199 })),
  stamp: Schema.Int,
  result: Schema.NullOr(
    Schema.Struct({
      requestId: uuid,
      id,
      phase: Schema.Literals([
        "queued",
        "cloning",
        "installing",
        "building",
        "starting",
        "live",
        "stopped",
        "failed",
      ]),
    }),
  ),
});

const conflict = () => new Response(null, { status: 409 });
export async function list() {
  const { rows } = await database.execute(sql`
    SELECT t.name,t.source,t.port,t.version,t.active_id AS "activeId",a.source AS active,a.verdict,
      CASE WHEN t.received < now()-interval '6 minutes' THEN 'offline'
        ELSE coalesce(latest.phase,'stopped') END AS phase,
      coalesce((SELECT json_agg(history ORDER BY history.id DESC) FROM (
        SELECT id,phase,operation,verdict,created_at AS "createdAt", reviewed_at AS "reviewedAt"
        FROM "PreviewRelease" WHERE name=t.name ORDER BY id DESC LIMIT 6
      ) history),'[]') AS history
    FROM "PreviewTarget" t
    LEFT JOIN "PreviewRelease" a ON a.id=t.active_id AND a.name=t.name
    LEFT JOIN LATERAL (SELECT phase FROM "PreviewRelease" WHERE name=t.name ORDER BY id DESC LIMIT 1) latest ON true
    WHERE current_schema()='nmt_web_preview_7c7376b' ORDER BY t.name`);
  return Response.json(rows, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function enqueue(input: typeof command.Type, owner: string) {
  const requestId = randomUUID();
  const result = await database.execute(sql`
    WITH accepted AS (
      UPDATE "PreviewTarget" SET version=${randomUUID()} WHERE name=${input.name}
      AND source=${input.source} AND version=${input.version}
      AND current_schema()='nmt_web_preview_7c7376b'
      AND received>now()-interval '6 minutes' AND (${input.action}='deploy' OR active_id IS NOT NULL)
      AND NOT EXISTS(SELECT 1 FROM "PreviewRelease" WHERE name=${input.name} AND finished_at IS NULL)
      RETURNING name,source
    ), saved AS (
      INSERT INTO "PreviewRelease"(request_id,name,owner_id,source,operation)
      SELECT ${requestId}, name,${owner},source,${input.action} FROM accepted RETURNING id
    ) SELECT id,pg_notify('nmt_preview_7c7376b_dispatch','ready') FROM saved`);
  const row = result.rows[0];
  return row
    ? Response.json({ id: row.id, requestId }, { status: 202 })
    : conflict();
}

export async function recordReview(
  input: typeof review.Type,
  operator: string,
) {
  // A rebuild of the same commit is a separate test subject. Lock the active
  // release and rotate the version so stale tabs cannot overwrite a verdict.
  const result = await database.execute(sql`
    WITH target AS (
      UPDATE "PreviewTarget" SET version=${randomUUID()} WHERE name=${input.name}
        AND active_id=${input.deploymentId} AND version=${input.version} AND source=${input.source}
        AND received>now()-interval '6 minutes' AND current_schema()='nmt_web_preview_7c7376b'
        AND NOT EXISTS(SELECT 1 FROM "PreviewRelease" WHERE name=${input.name} AND finished_at IS NULL)
      RETURNING name,active_id
    ) UPDATE "PreviewRelease" r SET verdict=${input.verdict},reviewed_by=${operator},reviewed_at=now()
      FROM target WHERE r.id=target.active_id AND r.name=target.name AND r.phase='live' RETURNING r.id`);
  return result.rows.length ? new Response(null, { status: 204 }) : conflict();
}

export async function sync(input: typeof report.Type) {
  return database.transaction(async (tx) => {
    const accepted = await tx.execute(sql`
      INSERT INTO "PreviewTarget" AS t (name,source,port,stamp,version,received)
      SELECT ${input.name},${input.source},${input.port},${input.stamp},${randomUUID()},now()
      WHERE current_schema()='nmt_web_preview_7c7376b'
      ON CONFLICT(name) DO UPDATE SET source=excluded.source,port=excluded.port,stamp=excluded.stamp,
        received=now(),version=CASE WHEN t.source<>excluded.source THEN excluded.version ELSE t.version END
      WHERE t.stamp<excluded.stamp RETURNING name`);
    if (!accepted.rows.length) return conflict();
    const result = input.result;
    if (!result) return new Response(null, { status: 204 });
    const finished = ["live", "stopped", "failed"].includes(result.phase);
    const changed = await tx.execute(sql`
      UPDATE "PreviewRelease" SET phase=CASE WHEN ${result.phase}='queued' THEN phase ELSE ${result.phase} END,
        dispatched_at=coalesce(dispatched_at,now()),finished_at=CASE WHEN ${finished} THEN now() ELSE NULL END
      WHERE name=${input.name} AND request_id=${result.requestId} AND id=${result.id} AND finished_at IS NULL
        AND (source=${input.source} OR ${result.phase}='failed')
        AND (${result.phase} IN ('queued','failed') OR operation=CASE WHEN ${result.phase}='stopped' THEN 'stop' ELSE 'deploy' END)
      RETURNING id`);
    if (!changed.rows.length) return conflict();
    if (finished) {
      await tx.execute(sql`UPDATE "PreviewTarget" SET version=${randomUUID()},active_id=CASE
        WHEN ${result.phase}='live' THEN ${result.id}::integer WHEN ${result.phase}='stopped' THEN NULL ELSE active_id END
        WHERE name=${input.name}`);
    }
    return new Response(null, { status: 204 });
  });
}

export async function pending() {
  const { rows } = await database.execute(sql`
    SELECT id,request_id AS "requestId",name,source,operation AS action,owner_id AS "userId"
    FROM "PreviewRelease" WHERE dispatched_at IS NULL AND finished_at IS NULL AND current_schema()='nmt_web_preview_7c7376b' ORDER BY id`);
  return rows;
}
