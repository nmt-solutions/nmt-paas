import { sql } from "drizzle-orm";
import type { database } from "..";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];

// Hold the owner lock across the measurement and the write. Pending removal
// still occupies space until the corresponding collector confirms deletion.
export async function retainedObjectBytes(tx: Tx, ownerId: string) {
  const usage = await tx.execute<{ used: string }>(sql`
    WITH retained AS (
      SELECT coalesce(release #> '{provenance,receipt}', execution->'publication',
        release #> '{provenance,upload}') AS content
      FROM "ResourceStarts"
      WHERE "ownerId"=${ownerId} AND workload='build'
        AND release #>> '{imageCleanup,state}' IS DISTINCT FROM 'removed'
    ), images AS (
      SELECT max((content->>'bytes')::bigint) AS bytes
      FROM retained WHERE content IS NOT NULL GROUP BY content->>'image'
    )
    SELECT coalesce((SELECT sum(bytes) FROM images),0)
      + coalesce((SELECT sum(octet_length(execution->>'taskLog')) FROM "ResourceStarts"
          WHERE "ownerId"=${ownerId} AND jsonb_typeof(execution->'taskLog') = 'string'),0)
      + coalesce((SELECT sum("payloadBytes") FROM "TaskRuns"
          WHERE "ownerId"=${ownerId} AND payload IS NOT NULL),0)
      + coalesce((SELECT sum(octet_length(payload)) FROM "TaskSchedules" WHERE "ownerId"=${ownerId}),0)
      + coalesce((SELECT sum(octet_length(result)) FROM "TaskResults" WHERE "ownerId"=${ownerId}),0)
      + coalesce((SELECT sum(octet_length(progress)) FROM "TaskCheckpoints" WHERE "ownerId"=${ownerId}),0)
      + coalesce((SELECT sum(bytes) FROM "Artifacts" WHERE "ownerId"=${ownerId}
          AND state NOT IN ('failed','removed')
          AND (state <> 'reserved' OR "expiresAt" > clock_timestamp())),0)
      + coalesce((SELECT sum(octet_length(l.message)) FROM "DeploymentLogs" l
          JOIN "Deployments" d ON d.id=l."deploymentId" WHERE d."userId"=${ownerId}),0) AS used
  `);
  const row = usage.rows[0];
  if (!row) throw new Error("Object usage unavailable");
  return BigInt(row.used);
}
