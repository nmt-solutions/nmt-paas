import "server-only";
import { randomBytes } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, desc, eq, isNull, sql } from "@repo/database/drizzle-orm";
import {
  Artifacts as files,
  ArtifactGrants as grants,
  ArtifactTransfers as transfers,
  ProjectServices as services,
} from "@repo/database/schema";
import { lockAccountPlan, utcMonth } from "./account";
import { ArtifactStore, artifactsEnabled } from "./artifact-store";
import {
  boundedBody,
  digest,
  StorageFailure,
  verify,
} from "./artifact-objects";
import { catalog } from "./platform-catalog";
import { lockProject, ProjectUnavailable } from "./project-definitions";
import { checkTaskStorage, SubmissionRejected } from "./task-submission";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
type File = typeof files.$inferSelect;
const uuid = Schema.String.check(Schema.isUUID(4));
export const ArtifactTarget = Schema.Struct({
  projectId: Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: 2147483647 }),
  ),
  serviceId: uuid,
});
type Target = typeof ArtifactTarget.Type & { ownerId: string };
const uploadLimit = 8 * 1024 * 1024;
export const ArtifactCommand = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("list"),
    before: Schema.optionalKey(uuid),
  }),
  Schema.Struct({
    action: Schema.Literal("upload"),
    requestId: uuid,
    name: Schema.NonEmptyString.check(
      Schema.isMaxLength(160),
      Schema.isPattern(/^[^\\/\p{Cc}\p{Cf}\p{Cs}]+$/u),
    ),
    bytes: Schema.Int,
    sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  }),
  Schema.Struct({ action: Schema.Literal("download"), id: uuid }),
  Schema.Struct({ action: Schema.Literal("check"), id: uuid }),
]);
type Command = typeof ArtifactCommand.Type;
const defaults = catalog.executionDefaults;
export const uploadExpiry = sql`clock_timestamp()+${defaults.uploadSessionTtlSeconds} * interval '1 second'`;

export class ArtifactError extends Schema.TaggedError<ArtifactError>()(
  "ArtifactError",
  {
    status: Schema.Literals([
      400, 403, 404, 409, 410, 413, 422, 429, 502, 503, 507,
    ]),
  },
) {}

function failure(cause: unknown) {
  if (cause instanceof ArtifactError) return cause;
  if (cause instanceof ProjectUnavailable)
    return new ArtifactError({ status: 404 });
  if (cause instanceof SubmissionRejected)
    return new ArtifactError({ status: 507 });
  if (cause instanceof StorageFailure)
    return new ArtifactError({ status: 502 });
  return new ArtifactError({ status: 503 });
}

async function scope(tx: Tx, target: Target) {
  const { ownerId, projectId, serviceId } = target;
  const { environmentId } = await lockProject(tx, ownerId, projectId);
  const { terms } = await lockAccountPlan(tx, ownerId);
  const [service] = await tx
    .select({ kind: services.kind })
    .from(services)
    .where(
      and(
        eq(services.id, serviceId),
        eq(services.projectId, projectId),
        eq(services.createdBy, ownerId),
        isNull(services.retirement),
      ),
    )
    .for("share");
  if (!service || service.kind === "database") throw new ProjectUnavailable();
  const owned = and(
    eq(files.ownerId, ownerId),
    eq(files.projectId, projectId),
    eq(files.serviceId, serviceId),
    eq(files.environmentId, environmentId),
    isNull(files.runId),
  );
  return { owned, terms, environmentId };
}

async function issue(tx: Tx, file: File, action: "write" | "read") {
  const token = randomBytes(32).toString("base64url");
  const lifetime = sql`clock_timestamp()+${defaults.artifactGatewayCredentialTtlSeconds} * interval '1 second'`;
  await tx.delete(grants).where(sql`${grants.expiresAt}<=clock_timestamp()`);
  await tx.insert(grants).values({
    verifier: digest(Buffer.from(token)),
    artifactId: file.id,
    action,
    expiresAt:
      action === "write"
        ? sql`least(${lifetime},${file.expiresAt.toISOString()}::timestamptz)`
        : lifetime,
  });
  return { id: file.id, token };
}

const checkUpload = Effect.fn("checkUpload")(function* (
  target: Target,
  id: string,
) {
  const store = yield* ArtifactStore;
  const pending = sql`(${files.state}='unknown' or (${files.state}='uploading' and ${files.expiresAt}<=clock_timestamp()))`;
  return yield* Effect.tryPromise({
    try: async () => {
      const file = await database.transaction(async (tx) => {
        const { owned } = await scope(tx, target);
        const [item] = await tx
          .select()
          .from(files)
          .where(and(owned, eq(files.id, id), pending));
        if (!item) throw new ProjectUnavailable();
        return item;
      });
      await store.read(file);
      return database.transaction(async (tx) => {
        const { owned } = await scope(tx, target);
        const [saved] = await tx
          .update(files)
          .set({ state: "ready" })
          .where(and(owned, eq(files.id, id), pending))
          .returning({ checked: files.id });
        if (!saved) throw new ProjectUnavailable();
        return saved;
      });
    },
    catch: failure,
  });
});

export const manageArtifacts = Effect.fn("manageArtifacts")(function* (
  target: Target,
  command: Command,
) {
  if (!artifactsEnabled) return yield* new ArtifactError({ status: 503 });
  if (command.action === "check")
    return yield* checkUpload(target, command.id).pipe(
      Effect.provide(ArtifactStore.layer),
    );
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const { owned, terms, environmentId } = await scope(tx, target);
        if (command.action === "list") {
          const items = await tx
            .select({
              id: files.id,
              name: files.name,
              bytes: files.bytes,
              sha256: files.sha256,
              state: files.state,
              expired: sql<boolean>`${files.expiresAt}<=clock_timestamp()`,
            })
            .from(files)
            .where(
              and(
                owned,
                sql`${files.state}<>'removed'`,
                command.before
                  ? sql`(${files.createdAt},${files.id}) < (
                select "createdAt",id from "Artifacts"
                where id=${command.before} and ${owned}
              )`
                  : undefined,
              ),
            )
            .orderBy(desc(files.createdAt), desc(files.id))
            .limit(101);
          return {
            items: items.slice(0, 100),
            more: items.length > 100,
            uploadLimit,
          };
        }
        if (command.action === "download") {
          const [file] = await tx
            .select()
            .from(files)
            .where(
              and(owned, eq(files.id, command.id), eq(files.state, "ready")),
            );
          if (!file) throw new ProjectUnavailable();
          return issue(tx, file, "read");
        }
        const { bytes, requestId, name, sha256 } = command;
        if (bytes < 1 || bytes > uploadLimit)
          throw new ArtifactError({ status: 413 });
        const [existing] = await tx
          .select()
          .from(files)
          .where(and(owned, eq(files.requestId, requestId)));
        if (existing) {
          if (
            existing.bytes !== bytes ||
            existing.name !== name ||
            existing.sha256 !== sha256
          )
            throw new ArtifactError({ status: 409 });
          if (existing.state === "ready") return { completed: existing.id };
          if (existing.state !== "reserved")
            throw new ArtifactError({ status: 409 });
          return issue(tx, existing, "write");
        }
        await checkTaskStorage(
          tx,
          target.ownerId,
          bytes,
          terms.maxArtifactAndTaskObjectBytes,
        );
        const [file] = await tx
          .insert(files)
          .values({
            ...target,
            environmentId,
            requestId,
            name,
            bytes,
            sha256,
            state: "reserved",
            expiresAt: uploadExpiry,
          })
          .returning();
        if (!file) throw new ProjectUnavailable();
        return issue(tx, file, "write");
      }),
    catch: failure,
  });
});

export async function recordDownload(tx: Tx, file: File, limit: number) {
  const [usage] = await tx
    .select({
      bytes: sql<number>`coalesce(sum(${transfers.bytes}),0)`.mapWith(Number),
    })
    .from(transfers)
    .where(
      and(
        eq(transfers.ownerId, file.ownerId),
        eq(transfers.monthStart, utcMonth),
      ),
    );
  if (!usage || usage.bytes + file.bytes > limit)
    throw new ArtifactError({ status: 429 });
  await tx.insert(transfers).values({
    ownerId: file.ownerId,
    artifactId: file.id,
    monthStart: utcMonth,
    bytes: file.bytes,
  });
}

// A transfer requires the live console session as well as a one-time,
// purpose-specific verifier. Claim before I/O and check again before release.
async function claim(
  tx: Tx,
  target: Target,
  action: "write" | "read",
  token: string,
) {
  const { owned, terms } = await scope(tx, target);
  const [grant] = await tx
    .delete(grants)
    .where(
      and(
        eq(grants.verifier, digest(Buffer.from(token))),
        eq(grants.action, action),
        sql`${grants.expiresAt}>clock_timestamp()`,
      ),
    )
    .returning();
  if (!grant) throw new ArtifactError({ status: 410 });
  const filter = and(owned, eq(files.id, grant.artifactId));
  if (action === "read") {
    const [file] = await tx
      .select()
      .from(files)
      .where(and(filter, eq(files.state, "ready")));
    if (!file) throw new ProjectUnavailable();
    return { file, grant };
  }
  await checkTaskStorage(
    tx,
    target.ownerId,
    0,
    terms.maxArtifactAndTaskObjectBytes,
  );
  const [file] = await tx
    .update(files)
    .set({ state: "uploading" })
    .where(
      and(
        filter,
        eq(files.state, "reserved"),
        sql`${files.expiresAt}>clock_timestamp()`,
      ),
    )
    .returning();
  if (!file) throw new ProjectUnavailable();
  return { file, grant };
}

export const transferArtifact = Effect.fn("transferArtifact")(function* (
  target: Target,
  request: Request,
) {
  const store = yield* ArtifactStore;
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(
    request.headers.get("authorization") ?? "",
  )?.[1];
  if (!token) return yield* new ArtifactError({ status: 403 });
  const action = request.method === "PUT" ? "write" : "read";
  return yield* Effect.tryPromise({
    try: async () => {
      const { file, grant } = await database.transaction((tx) =>
        claim(tx, target, action, token),
      );
      let data;
      if (action === "write") {
        let state: "failed" | "unknown" = "failed";
        try {
          if (
            request.headers.get("content-length") !== String(file.bytes) ||
            request.headers.has("content-encoding")
          )
            throw new ArtifactError({ status: 413 });
          const signal = AbortSignal.any([
            request.signal,
            AbortSignal.timeout(30000),
          ]);
          const body = await boundedBody(request.body, file.bytes, signal);
          verify(file, body);
          // The request body can outlive a grant or a project change.
          await database.transaction(async (tx) => {
            const { owned, terms } = await scope(tx, target);
            await checkTaskStorage(
              tx,
              target.ownerId,
              0,
              terms.maxArtifactAndTaskObjectBytes,
            );
            const [current] = await tx
              .select({ id: files.id })
              .from(files)
              .where(
                and(
                  owned,
                  eq(files.id, file.id),
                  eq(files.state, "uploading"),
                  sql`clock_timestamp()<${grant.expiresAt.toISOString()}::timestamptz`,
                ),
              );
            if (!current) throw new ArtifactError({ status: 410 });
          });
          signal.throwIfAborted();
          state = "unknown";
          await store.publish(file, body);
        } catch (error) {
          if (error instanceof StorageFailure && error.reason === "rejected")
            state = "failed";
          await database
            .update(files)
            .set({ state })
            .where(and(eq(files.id, file.id), eq(files.state, "uploading")));
          if (state === "unknown") throw new ArtifactError({ status: 503 });
          if (error instanceof StorageFailure && error.reason === "invalid")
            throw new ArtifactError({ status: 422 });
          throw error;
        }
      } else data = await store.read(file);

      await database.transaction(async (tx) => {
        const { owned, terms } = await scope(tx, target);
        const filter = and(
          owned,
          eq(files.id, file.id),
          sql`clock_timestamp()<${grant.expiresAt.toISOString()}::timestamptz`,
        );
        if (action === "read") {
          const [current] = await tx
            .select()
            .from(files)
            .where(and(filter, eq(files.state, "ready")));
          if (!current) throw new ArtifactError({ status: 410 });
          await recordDownload(tx, current, terms.monthlyPublicEgressBytes);
        } else {
          const [saved] = await tx
            .update(files)
            .set({ state: "ready" })
            .where(and(filter, eq(files.state, "uploading")))
            .returning();
          if (!saved) throw new ArtifactError({ status: 410 });
        }
      });
      return data;
    },
    catch: failure,
  });
});
