import "server-only";
import { createHash, randomBytes } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, gt, isNull, sql } from "@repo/database/drizzle-orm";
import {
  TaskTriggerCredentials as keys,
  ProjectServices as services,
} from "@repo/database/schema";
import { currentJobRelease } from "./job-releases";
import { jobRegistration, type IssueTaskKey } from "./job-settings";
import { lockProject, ProjectUnavailable } from "./project-definitions";
import {
  currentInstallation,
  releasesEnabled,
  selection,
} from "./source-releases";
import { lockTaskService, PinUnavailable } from "./task-release-pins";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
const bearer = Schema.is(
  Schema.String.check(Schema.isPattern(/^Bearer nmt_jobs_[a-zA-Z0-9_-]{43}$/)),
);

function verifier(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export class InvalidTaskKey extends Schema.TaggedError<InvalidTaskKey>()(
  "InvalidTaskKey",
  {},
) {}

export const issueTaskKey = Effect.fn("issueTaskKey")(function* (
  ownerId: string,
  input: typeof IssueTaskKey.Type,
) {
  if (!releasesEnabled) return yield* new PinUnavailable({ reason: "scope" });
  const { projectId, environmentId, serviceId, consumerId } = input;
  const target = { ownerId, projectId, environmentId, serviceId };
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const { service } = await lockTaskService(tx, target);
        const release = await currentJobRelease(tx, target);
        const registration = await jobRegistration(
          tx,
          service,
          environmentId,
          await currentInstallation(tx, ownerId),
          selection(service),
          release,
          [],
          { kind: "submission", consumerId },
        );
        if (
          !registration?.target ||
          registration.revokeOnly ||
          registration.target.revision !== input.revision ||
          registration.target.registrationId !== input.registrationId ||
          !registration.consumers.some(
            (member) => member.kind === "backend" && member.enabled,
          )
        )
          throw new ProjectUnavailable();

        const token = "nmt_jobs_" + randomBytes(32).toString("base64url");
        const credential = {
          ...target,
          consumerId,
          scope: registration.scope,
          verifier: verifier(token),
          expiresAt: sql`clock_timestamp() + interval '720 hours'`,
        };
        const [issued] = await tx
          .insert(keys)
          .values(credential)
          .onConflictDoUpdate({
            target: [keys.serviceId, keys.consumerId],
            set: credential,
            setWhere: sql`${keys.expiresAt} <= clock_timestamp() OR ${keys.scope} <> ${registration.scope}`,
          })
          .returning({ expiresAt: keys.expiresAt });
        if (!issued) throw new ProjectUnavailable();
        return { token, expiresAt: issued.expiresAt };
      }),
    catch: (error) =>
      new PinUnavailable({
        reason: error instanceof ProjectUnavailable ? "scope" : "storage",
      }),
  }).pipe(Effect.uninterruptible);
});

// The bearer locates a possible project. Recheck the exact credential and
// its consumer after taking the same project lock as revocation.
export async function authenticateBackend(
  tx: Tx,
  authorization: string | null,
) {
  if (!bearer(authorization)) throw new InvalidTaskKey();
  const matches = eq(keys.verifier, verifier(authorization.slice(7)));
  const [candidate] = await tx
    .select({ ownerId: keys.ownerId, projectId: keys.projectId })
    .from(keys)
    .where(matches);
  if (!candidate) throw new InvalidTaskKey();
  const project = await lockProject(tx, candidate.ownerId, candidate.projectId);
  const [key] = await tx
    .select({
      ownerId: keys.ownerId,
      projectId: keys.projectId,
      environmentId: keys.environmentId,
      serviceId: keys.serviceId,
      consumerId: keys.consumerId,
      scope: keys.scope,
    })
    .from(keys)
    .innerJoin(
      services,
      and(
        eq(services.id, keys.consumerId),
        eq(services.createdBy, keys.ownerId),
        eq(services.projectId, keys.projectId),
        eq(services.kind, "backend"),
        isNull(services.retirement),
      ),
    )
    .where(
      and(
        matches,
        eq(keys.projectId, project.id),
        eq(keys.ownerId, candidate.ownerId),
        eq(keys.environmentId, project.environmentId),
        gt(keys.expiresAt, sql`clock_timestamp()`),
      ),
    )
    .for("share");
  if (!key) throw new InvalidTaskKey();
  return key;
}
