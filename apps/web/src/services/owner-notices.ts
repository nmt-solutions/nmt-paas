import "server-only";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { sql } from "@repo/database/drizzle-orm";
import type { OwnerNotices } from "@repo/database/schema";
import { emailScope } from "./resend";

export class NoticesUnavailable extends Schema.TaggedError<NoticesUnavailable>()(
  "NoticesUnavailable",
  {},
) {}

export type Notice = Pick<
  typeof OwnerNotices.$inferSelect,
  "id" | "status" | "createdAt" | "event"
> & {
  project: string | null;
  service: string | null;
  serviceId: string | null;
  version: number | null;
  held: {
    serviceId: string;
    releaseId: string;
    name: string;
    version: number;
  }[];
};

// Read the current resource relationships. The outbox identifies the cause
// and the immutable versions, never the authority to view a project.
export const visibleNotices = sql`
  select n.id, n.status, n."createdAt", n.event, p.name as project,
    s.name as service, s.id as "serviceId", j.version, jobs.held
  from "OwnerNotices" n
  join "UserAccounts" a on a."ownerId"=n."ownerId"
  left join "ResourceStarts" r on r."ownerId"=n."ownerId" and r."requestId"=n."requestId"
  left join "Projects" p on p.id=r."projectId" and p."userId"=n."ownerId"
    and p."productionEnvironmentId"=r."environmentId" and p."resourceStatus"='active'
  left join "ProjectServices" s on s.id=r."serviceId" and s."createdBy"=n."ownerId"
    and s."projectId"=p.id and s.retirement is null
  left join "JobReleases" j on j."ownerId"=n."ownerId" and j."releaseId"=n."requestId" and j."serviceId"=s.id
  left join "JobReviewEmailOutbox" m on n.event='published'
    and m."ownerId"=n."ownerId" and m."releaseId"=n."requestId"
  left join "ApiReviewEmailOutbox" api on api.transition=n.event
    and api."ownerId"=n."ownerId" and api."requestId"=n."requestId"
  cross join lateral (
    select coalesce(jsonb_agg(jsonb_build_object(
      'serviceId',job.id, 'name',job.name, 'version',h.version, 'releaseId',h."releaseId")
      order by job.id,h.version),'[]') as held
    from "JobReleases" h
    join "ResourceStarts" b on b."ownerId"=h."ownerId" and b."requestId"=h."releaseId"
      and b."projectId"=p.id and b."environmentId"=p."productionEnvironmentId"
      and b."serviceId"=h."serviceId" and b.workload='build' and b.state='released'
    join "ProjectServices" job on job.id=h."serviceId" and job."projectId"=p.id
      and job."createdBy"=h."ownerId" and job.retirement is null and job.kind='job'
    where h."ownerId"=n."ownerId"
      and h."releaseId"=any(coalesce(m."heldReleaseIds",api."heldReleaseIds"))
      and (n.event<>'published' or (h."serviceId"=s.id and h.version<j.version))
  ) jobs
  where (n.event='exhausted'
    or (n.event='published' and j.version is not null and s.kind='job' and r.workload='build'
        and r.state='released' and r.release->>'id'=j."releaseId"::text)
    or (n.event<>'published' and s.kind in ('frontend','backend') and r.workload=s.kind::text
        and r.release is not null and (api."releaseId" is null or (
          s.kind='backend' and api."releaseId"::text=case n.event
            when 'rollback' then r.release->>'replaces' else r.release->>'id' end
        ))))
    and jsonb_array_length(jobs.held)=coalesce(cardinality(m."heldReleaseIds"),cardinality(api."heldReleaseIds"),0)
`;

export const ownerNotices = Effect.fn("ownerNotices")(function* (
  ownerId: string,
  before?: string,
) {
  const page = yield* Effect.tryPromise({
    try: () =>
      database.execute<Notice>(sql`
      ${visibleNotices}
        and n."ownerId"=${ownerId}
        ${before ? sql`and n.sequence < (select sequence from "OwnerNotices" where "ownerId"=${ownerId} and id=${before})` : sql``}
      order by n.sequence desc limit 11
    `),
    catch: () => new NoticesUnavailable(),
  });
  return {
    items: page.rows.slice(0, 10),
    older: page.rows.length > 10,
    emailEnabled: Boolean(emailScope()),
  };
});
