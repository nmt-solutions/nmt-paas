import "server-only";
import { ManagementLimited, reserveManagement } from "./management-limit";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import {
  and,
  desc,
  eq,
  gt,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
} from "@repo/database/drizzle-orm";
import {
  Apps,
  Deployments,
  Projects,
  ServiceClientCredentials as credentials,
} from "@repo/database/schema";

const id = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(2_147_483_647),
);
export const Service = Schema.Struct({ projectId: id, serviceId: id });
type Service = typeof Service.Type;
const generationId = Schema.String.check(Schema.isUUID(4));
const Revoke = Schema.Struct({
  action: Schema.Literal("revoke"),
  id: generationId,
});
const Generate = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("issue"),
    id: Schema.optional(generationId),
  }),
  Schema.Struct({ action: Schema.Literal("rotate"), id: generationId }),
]);
export const Command = Schema.Union([Generate, Revoke]);
type Change =
  | { action: "read" }
  | typeof Revoke.Type
  | (typeof Generate.Type & { verifier: string });

export class CredentialUnavailable extends Schema.TaggedError<CredentialUnavailable>()(
  "CredentialUnavailable",
  {},
) {}

const permission = {
  environment: "production",
  operation: "status",
} as const;

const StatusRequest = Schema.Struct({
  ...Service.fields,
  environment: Schema.Literal(permission.environment),
  operation: Schema.Literal(permission.operation),
});

const Authorization = Schema.String.check(
  Schema.isPattern(/^Bearer nmt_client_[A-Za-z0-9_-]{43}$/i),
);

// Only this projection may leave the store for the owner.
const metadata = {
  id: credentials.id,
  projectId: credentials.projectId,
  serviceId: credentials.serviceId,
  environment: credentials.environment,
  operation: credentials.operation,
  issuedAt: credentials.issuedAt,
  expiresAt: credentials.expiresAt,
  rotatedAt: credentials.rotatedAt,
  lastUsedAt: credentials.lastUsedAt,
  revokedAt: credentials.revokedAt,
  expired: sql<boolean>`${credentials.expiresAt} <= clock_timestamp()`,
};

function forService(service: Service, ownerId: string) {
  return and(
    eq(credentials.ownerId, ownerId),
    eq(credentials.projectId, service.projectId),
    eq(credentials.serviceId, service.serviceId),
    eq(credentials.environment, permission.environment),
    eq(credentials.operation, permission.operation),
  );
}

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];

// Keep the owner and active state stable until the operation commits.
async function serviceOwner(tx: Transaction, service: Service) {
  const [owned] = await tx
    .select({ ownerId: Projects.userId })
    .from(Apps)
    .innerJoin(Projects, eq(Apps.projectId, Projects.id))
    .where(
      and(
        eq(Projects.id, service.projectId),
        eq(Projects.resourceStatus, "active"),
        eq(Apps.id, service.serviceId),
        eq(Apps.createdBy, Projects.userId),
        eq(Apps.resourceStatus, "active"),
      ),
    )
    .for("share");
  return owned?.ownerId;
}

function manage(service: Service, ownerId: string, change: Change) {
  return database.transaction(async (tx) => {
    if ((await serviceOwner(tx, service)) !== ownerId) {
      return { status: 404 } as const;
    }

    const scope = forService(service, ownerId);
    if (change.action === "read") {
      const [credential] = await tx
        .select(metadata)
        .from(credentials)
        .where(scope);
      return { status: 200, credential: credential ?? null } as const;
    }

    if (change.action === "revoke") {
      const [credential] = await tx
        .update(credentials)
        .set({ revokedAt: sql`clock_timestamp()` })
        .where(
          and(
            scope,
            eq(credentials.id, change.id),
            isNull(credentials.revokedAt),
          ),
        )
        .returning(metadata);
      if (!credential) {
        return { status: 409 } as const;
      }
      return { status: 200, credential } as const;
    }

    const generation = {
      verifier: change.verifier,
      issuedAt: sql`now()`,
      expiresAt: sql`now() + interval '720 hours'`,
    };

    if (change.id) {
      const rotating = change.action === "rotate";
      const eligible = rotating
        ? and(
            isNull(credentials.revokedAt),
            gt(credentials.expiresAt, sql`clock_timestamp()`),
          )
        : or(
            isNotNull(credentials.revokedAt),
            lte(credentials.expiresAt, sql`clock_timestamp()`),
          );
      const [credential] = await tx
        .update(credentials)
        .set({
          ...generation,
          id: sql`gen_random_uuid()`,
          rotatedAt: rotating ? sql`now()` : null,
          revokedAt: null,
          lastUsedAt: null,
        })
        .where(and(scope, eq(credentials.id, change.id), eligible))
        .returning(metadata);
      if (!credential) {
        return { status: 409 } as const;
      }
      return { status: 200, credential } as const;
    }

    const [credential] = await tx
      .insert(credentials)
      .values({
        ...service,
        ...permission,
        ownerId,
        ...generation,
      })
      .onConflictDoNothing()
      .returning(metadata);
    if (!credential) {
      return { status: 409 } as const;
    }
    return { status: 200, credential } as const;
  });
}

function readStatus(service: Service, verifier: string) {
  return database.transaction(async (tx) => {
    const ownerId = await serviceOwner(tx, service);
    if (!ownerId) {
      return null;
    }

    const [credential] = await tx
      .select({ id: credentials.id, verifier: credentials.verifier })
      .from(credentials)
      .where(forService(service, ownerId));
    if (
      !credential ||
      !timingSafeEqual(Buffer.from(verifier), Buffer.from(credential.verifier))
    ) {
      return null;
    }

    // Recheck the entire scope and generation after any wait for the write lock.
    const [used] = await tx
      .update(credentials)
      .set({ lastUsedAt: sql`clock_timestamp()` })
      .where(
        and(
          forService(service, ownerId),
          eq(credentials.id, credential.id),
          eq(credentials.verifier, credential.verifier),
          isNull(credentials.revokedAt),
          gt(credentials.expiresAt, sql`clock_timestamp()`),
        ),
      )
      .returning({ id: credentials.id });
    if (!used) {
      return null;
    }

    const seconds = await reserveManagement(tx, ownerId);
    if (seconds) throw new ManagementLimited({ seconds });

    const [deployment] = await tx
      .select({ deploymentId: Deployments.id, status: Deployments.status })
      .from(Deployments)
      .where(
        and(
          eq(Deployments.appId, service.serviceId),
          eq(Deployments.env, permission.environment),
          eq(Deployments.createdBy, ownerId),
          eq(Deployments.userId, ownerId),
          eq(Deployments.resourceStatus, "active"),
        ),
      )
      .orderBy(desc(Deployments.id))
      .limit(1);
    return { deployment: deployment ?? null };
  });
}

function query<A>(run: () => Promise<A>) {
  return Effect.tryPromise({
    try: run,
    catch: (error) =>
      error instanceof ManagementLimited ? error : new CredentialUnavailable(),
  }).pipe(
    Effect.timeoutOrElse({
      duration: "10 seconds",
      orElse: () => Effect.fail(new CredentialUnavailable()),
    }),
  );
}

const store = {
  status: (service: Service, verifier: string) =>
    query(() => readStatus(service, verifier)),
  manage: (service: Service, ownerId: string, change: Change) =>
    query(() => manage(service, ownerId, change)),
};

export class ClientCredentials extends Context.Service<
  ClientCredentials,
  typeof store
>()("web/services/ClientCredentials") {
  static readonly layer = Layer.succeed(ClientCredentials, store);
}

function digest(secret: string) {
  return createHash("sha256").update(secret).digest("hex");
}

export const clientStatus = Effect.fnUntraced(function* (
  params: unknown,
  authorization: string | null,
) {
  const service = yield* Schema.decodeUnknownEffect(StatusRequest)(params);
  const header =
    yield* Schema.decodeUnknownEffect(Authorization)(authorization);
  const credentials = yield* ClientCredentials;
  return yield* credentials.status(
    service,
    digest(header.slice("Bearer ".length)),
  );
});

export const manageCredential = Effect.fnUntraced(function* (
  service: Service,
  ownerId: string,
  command: typeof Command.Type | { action: "read" },
) {
  const credentials = yield* ClientCredentials;
  if (command.action === "read" || command.action === "revoke") {
    return yield* credentials.manage(service, ownerId, command);
  }

  const secret = yield* Effect.try({
    try: () => "nmt_client_" + randomBytes(32).toString("base64url"),
    catch: () => new CredentialUnavailable(),
  });
  const result = yield* credentials.manage(service, ownerId, {
    ...command,
    verifier: digest(secret),
  });
  if (result.status !== 200) {
    return result;
  }
  return { ...result, secret };
});
