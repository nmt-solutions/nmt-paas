import "server-only";
import { joinedRequest } from "@repo/api-sdk/joined-request";
import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { database, type Transaction } from "@repo/database";
import {
  decodeExecution,
  isTaskWorkload,
  type ExecutionCommand,
} from "@repo/api-sdk/node-execution";
import { and, eq, isNull, sql } from "@repo/database/drizzle-orm";
import {
  FrontendConfiguration as config,
  ProjectServices,
  SecretAccessEvents,
  ResourceStarts as starts,
  SecurityAudit,
  ServiceSecrets as secrets,
  ServiceSecretVersions as versions,
} from "@repo/database/schema";
import { lockProject, ProjectUnavailable } from "./project-definitions";
import { SecretCustody, SecretError, type Secret } from "./secret-custody";
import { removeApprovedCopy } from "./secret-artifacts";
import {
  allowedConsumers,
  buildCanaryName,
  consumers,
  type PrivateConsumer,
} from "../utils/secret-consumers";

const uuid = Schema.String.check(Schema.isUUID(4));
export const SecretTarget = Schema.Struct({
  projectId: Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: 2_147_483_647 }),
  ),
  serviceId: uuid,
});
type Target = typeof SecretTarget.Type;
type Scope = Target & { ownerId: string; environmentId: string };
type Kind = typeof ProjectServices.$inferSelect.kind;

const value = Schema.RedactedFromValue(
  // Unpaired surrogates would silently change when encoded as UTF-8.
  Schema.NonEmptyString.check(
    Schema.isMaxLength(16_384),
    Schema.isPattern(/^\P{Cs}+$/u),
  ),
  { disallowEncode: true },
);
const reference = {
  environmentId: uuid,
  id: uuid,
  version: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: 2_147_483_647 }),
  ),
};
const name = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/),
);
const publicValue = Schema.NonEmptyString.check(
  Schema.isMaxLength(16_384),
  Schema.isPattern(/^[^\p{Cs}\p{Cc}]+$/u),
);
export const SecretCommand = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("createPublic"),
    environmentId: uuid,
    name,
    value: publicValue,
  }),
  Schema.Struct({
    action: Schema.Literal("updatePublic"),
    ...reference,
    value: publicValue,
  }),
  Schema.Struct({
    action: Schema.Literal("create"),
    environmentId: uuid,
    name,
    consumer: Schema.optional(Schema.Literals(consumers)),
    value,
  }),
  Schema.Struct({
    action: Schema.Literal("bind"),
    ...reference,
    consumer: Schema.NullOr(Schema.Literals(consumers)),
  }),
  Schema.Struct({
    action: Schema.Literal("update"),
    ...reference,
    value,
  }),
  Schema.Struct({
    action: Schema.Literal("rotate"),
    ...reference,
  }),
  Schema.Struct({
    action: Schema.Literal("revoke"),
    ...reference,
    backupVersion: Schema.optional(reference.version),
  }),
  Schema.Struct({
    action: Schema.Literal("recover"),
    ...reference,
    backupVersion: reference.version,
  }),
  Schema.Struct({
    action: Schema.Literal("verify"),
    ...reference,
  }),
  Schema.Struct({
    action: Schema.Literal("check"),
    ...reference,
    consumer: Schema.Literals(consumers),
  }),
]);

type Roots = {
  legacy: Redacted.Redacted<string>;
  service: Redacted.Redacted<string>;
};

export class SecretRoot extends Context.Service<SecretRoot, Roots>()(
  "web/services/SecretRoot",
) {
  static readonly layer = Layer.sync(SecretRoot, () => ({
    legacy: Redacted.make(process.env.ENV_ENCRYPTION_KEY ?? ""),
    service: Redacted.make(process.env.SERVICE_SECRET_KEY ?? ""),
  }));
}

function encryptionContext(secret: Secret, root: Roots) {
  const { keyVersion } = secret;
  const legacy = Redacted.value(root.legacy);
  const hex = keyVersion === 1 ? legacy : Redacted.value(root.service);
  if (
    !/^[0-9a-f]{64}$/i.test(hex) ||
    (keyVersion !== 1 && hex.toLowerCase() === legacy.toLowerCase())
  ) {
    throw new SecretError({ status: 503 });
  }

  // Keep existing envelopes readable. Rotated keys use an independent root
  // and a different key per secret and generation.
  const key = hkdfSync(
    "sha256",
    Buffer.from(hex, "hex"),
    "nmt/service-secrets",
    keyVersion === 1
      ? "aes-256-gcm/v1"
      : `aes-256-gcm/${secret.id}/v${keyVersion}`,
    32,
  );
  const aad = Buffer.from(
    JSON.stringify([
      // Preserve the exact purpose of unbound Story 13 envelopes.
      secret.consumer === null
        ? "service-verification"
        : "service-" + secret.consumer,
      secret.ownerId,
      secret.projectId,
      secret.serviceId,
      secret.environmentId,
      secret.id,
      secret.name,
      secret.version,
      keyVersion,
    ]),
  );
  return { key: Buffer.from(key), aad };
}

function seal(
  secret: Secret,
  root: Roots,
  input: Redacted.Redacted<string | Buffer>,
) {
  const { key, aad } = encryptionContext(secret, root);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  key.fill(0);
  cipher.setAAD(aad);
  const plain = Redacted.value(input);
  const encrypted =
    typeof plain === "string"
      ? cipher.update(plain, "utf8")
      : cipher.update(plain);
  return Buffer.concat([
    nonce,
    encrypted,
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
}

function recover(secret: Secret, root: Roots, ciphertext: string) {
  // Buffer accepts truncated and non-canonical base64. Reject those before
  // splitting off the fixed 12-byte nonce and full 16-byte authentication tag.
  const bytes = Buffer.from(ciphertext, "base64");
  if (bytes.length <= 28 || bytes.toString("base64") !== ciphertext) {
    throw new SecretError({ status: 503 });
  }
  const { key, aad } = encryptionContext(secret, root);
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12), {
    authTagLength: 16,
  });
  key.fill(0);
  decipher.setAAD(aad);
  decipher.setAuthTag(bytes.subarray(-16));
  const plaintext = decipher.update(bytes.subarray(12, -16));
  try {
    // GCM emits all plaintext in update. Never release it until final
    // authenticates the complete envelope, including the consumer.
    decipher.final();
    return Redacted.make(plaintext);
  } catch {
    plaintext.fill(0);
    throw new SecretError({ status: 503 });
  }
}

function dispose(value: Redacted.Redacted<Buffer>) {
  Redacted.value(value).fill(0);
  Redacted.wipeUnsafe(value);
}

function owned(scope: Scope, table: typeof secrets | typeof config = secrets) {
  return and(
    eq(table.ownerId, scope.ownerId),
    eq(table.projectId, scope.projectId),
    eq(table.serviceId, scope.serviceId),
    eq(table.environmentId, scope.environmentId),
    // Managed database roles never participate in user secret operations,
    // even for a caller who knows the exact internal UUID.
    sql`${table.name} not like '@postgres/%'`,
  );
}

async function authorize(tx: Transaction, target: Target, ownerId: string) {
  const project = await lockProject(tx, ownerId, target.projectId);
  const [service] = await tx
    .select({ id: ProjectServices.id, kind: ProjectServices.kind })
    .from(ProjectServices)
    .where(
      and(
        eq(ProjectServices.projectId, project.id),
        eq(ProjectServices.id, target.serviceId),
        eq(ProjectServices.createdBy, ownerId),
        isNull(ProjectServices.retirement),
      ),
    )
    .for("share");
  if (!service) {
    throw new SecretError({ status: 404 });
  }
  return {
    scope: {
      projectId: project.id,
      serviceId: service.id,
      environmentId: project.environmentId,
      ownerId,
    },
    kind: service.kind,
  };
}

function withService<A>(
  target: Target,
  ownerId: string,
  run: (tx: Transaction, scope: Scope, kind: Kind) => Promise<A>,
) {
  return Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const { scope, kind } = await authorize(tx, target, ownerId);
        return run(tx, scope, kind);
      }),
    catch: (error) => {
      if (error instanceof SecretError) return error;
      return new SecretError({
        status: error instanceof ProjectUnavailable ? 404 : 503,
      });
    },
  });
}

const accessActions = {
  list: "Secrets listed",
  create: "Secret created",
  update: "Secret updated",
  verify: "Secret checked",
  build: "Build secret accessed",
  runtime: "Runtime secret accessed",
  job: "Job secret accessed",
  bind: "Secret access changed",
  rotate: "Secret key rotated",
  revoke: "Secret revoked",
  recover: "Secret recovered",
};

async function audit(
  tx: Transaction,
  scope: Scope,
  action: typeof SecretAccessEvents.$inferInsert.action,
  secret?: Secret,
  actor:
    | "Owner"
    | "Build worker"
    | "Database broker"
    | "Runtime controller" = "Owner",
) {
  const { ownerId, projectId, serviceId, environmentId } = scope;
  const target = { projectId, serviceId, environmentId };
  const [event] = await tx
    .insert(SecretAccessEvents)
    .values({
      ...target,
      actorId: ownerId,
      action,
      secretId: secret?.id,
      version: secret?.version,
      keyVersion: secret?.keyVersion,
      consumer: secret?.consumer,
    })
    .returning({ id: SecretAccessEvents.id });
  if (!event) throw new SecretError({ status: 503 });
  // Both receipts commit before the one-use handoff. Project only the
  // immutable identity and version, never the secret or consumer settings.
  await tx.insert(SecurityAudit).values({
    ...target,
    id: event.id,
    principalId: ownerId,
    actor,
    category: "secret",
    action: accessActions[action],
    subjectId: secret?.id,
    revision: secret?.version,
  });
  return event.id;
}

export const listSecrets = Effect.fnUntraced(function* (
  target: Target,
  ownerId: string,
) {
  const custody = yield* SecretCustody;
  return yield* withService(target, ownerId, async (tx, scope, kind) => {
    const items = await tx
      .select({
        id: secrets.id,
        name: secrets.name,
        version: secrets.version,
        keyVersion: versions.keyVersion,
        revokedAt: secrets.revokedAt,
        consumer: versions.consumer,
        digest: sql<string>`encode(sha256(convert_to(${versions.ciphertext}, 'UTF8')), 'hex')`,
        recovered: sql<boolean>`EXISTS (
          SELECT 1 FROM ${SecretAccessEvents}
          WHERE ${SecretAccessEvents.secretId} = ${secrets.id}
            AND ${SecretAccessEvents.version} = ${secrets.version}
            AND ${SecretAccessEvents.action} = 'recover'
        )`,
      })
      .from(secrets)
      .leftJoin(
        versions,
        and(
          eq(secrets.id, versions.secretId),
          eq(secrets.version, versions.version),
        ),
      )
      .where(owned(scope))
      .orderBy(secrets.name);
    const publicValues =
      kind === "frontend"
        ? await tx
            .select({
              id: config.id,
              name: config.name,
              version: config.version,
              value: config.value,
            })
            .from(config)
            .where(owned(scope, config))
            .orderBy(config.name)
        : [];
    await audit(tx, scope, "list");
    const authority = items.length
      ? await custody.list(scope).catch(() => undefined)
      : undefined;
    const metadata = items.map(({ digest, recovered, ...item }) => {
      const current = authority?.get(item.id);
      const revokedAt = current?.revokedAt ?? item.revokedAt;
      const inactive = {
        ...item,
        consumer: null,
        revokedAt: revokedAt?.toISOString() ?? null,
        backup: null,
      };
      if (revokedAt) {
        return {
          ...inactive,
          version: current?.revokedAt ? current.version : item.version,
          keyVersion: current?.revokedAt ? current.keyVersion : item.keyVersion,
          recovery: "revoked",
        } as const;
      }
      if (
        !current ||
        current.name !== item.name ||
        current.version < item.version
      ) {
        return { ...inactive, recovery: "unavailable" } as const;
      }
      if (
        current.version !== item.version ||
        current.keyVersion !== item.keyVersion ||
        current.consumer !== item.consumer ||
        current.digest !== digest
      ) {
        return {
          ...inactive,
          recovery: "required",
          backup: { version: current.version, consumer: current.consumer },
        } as const;
      }
      return {
        ...item,
        revokedAt: null,
        backup: null,
        recovery: recovered ? "recovered" : "saved",
      } as const;
    });
    return {
      environmentId: scope.environmentId,
      kind,
      items: metadata,
      publicValues,
    };
  });
});

export type SecretList = Effect.Success<ReturnType<typeof listSecrets>>;

type Reference = Pick<Secret, "id" | "version">;

// Operator adapter only. The owner API cannot register an exposure, supply
// paths or choose arbitrary artifacts. The independent approval records the
// attempt before filesystem work and survives an interrupted response.
export const removeExposedArtifact = Effect.fnUntraced(function* (
  target: Target,
  ownerId: string,
  request: Reference & { environmentId: string; artifactId: string },
  directory: string,
) {
  const custody = yield* SecretCustody;
  return yield* withService(target, ownerId, async (tx, scope) => {
    if (scope.environmentId !== request.environmentId)
      throw new SecretError({ status: 404 });
    const [item] = await tx
      .select({ version: secrets.version, revokedAt: secrets.revokedAt })
      .from(secrets)
      .innerJoin(
        versions,
        and(
          eq(versions.secretId, secrets.id),
          eq(versions.version, request.version),
        ),
      )
      .where(and(owned(scope), eq(secrets.id, request.id)));
    if (
      !item ||
      item.version < request.version ||
      (item.version === request.version && !item.revokedAt)
    ) {
      throw new SecretError({ status: 409 });
    }
    const approval = await custody.exposure(
      scope,
      request.id,
      request.version,
      request.artifactId,
      directory,
    );
    if (approval.removedAt) return;
    await removeApprovedCopy(directory, approval);
    await custody.removed(approval.id);
  });
});

// A stale restore must also close existing SQL sessions. Compare the
// envelopes without recovering a password on the connection path.
export async function currentPostgresAccess(
  tx: Transaction,
  scope: Scope,
  run: {
    volumeId: string;
    executionId: string;
    postgresCredentialVolume?: string;
  },
  custody: SecretCustody["Service"],
  change?: { version: number; addresses: readonly string[] },
) {
  const credentialVolume = run.postgresCredentialVolume ?? run.volumeId;
  const [consumer] = await tx
    .select({
      id: secrets.id,
      digest: sql<string>`encode(sha256(convert_to(${versions.ciphertext}, 'UTF8')), 'hex')`,
    })
    .from(secrets)
    .innerJoin(
      versions,
      and(
        eq(versions.secretId, secrets.id),
        eq(versions.version, secrets.version),
      ),
    )
    .where(
      and(
        eq(secrets.projectId, scope.projectId),
        eq(secrets.ownerId, scope.ownerId),
        eq(secrets.serviceId, scope.serviceId),
        eq(secrets.environmentId, scope.environmentId),
        eq(secrets.name, `@postgres/${credentialVolume}/consumer`),
        eq(secrets.version, 1),
        eq(versions.keyVersion, 1),
        isNull(secrets.revokedAt),
        isNull(versions.consumer),
      ),
    );
  if (!consumer) throw new SecretError({ status: 404 });
  return custody.postgresAccess(
    scope,
    credentialVolume,
    run.executionId,
    consumer,
    change,
  );
}

// PostgreSQL identities are separate envelopes in the same custody and
// retirement inventory. Their names cannot be created by the secret editor.
export async function postgresPassword(
  tx: Transaction,
  scope: Scope,
  volumeId: string,
  role: "admin" | "consumer",
  root: Roots,
  custody: SecretCustody["Service"],
  initialize = false,
  actor: "Owner" | "Database broker" = "Database broker",
) {
  const name = `@postgres/${volumeId}/${role}`;
  const [row] = await tx
    .select({ secret: secrets, version: versions })
    .from(secrets)
    .innerJoin(
      versions,
      and(
        eq(versions.secretId, secrets.id),
        eq(versions.version, secrets.version),
      ),
    )
    .where(
      and(
        eq(secrets.projectId, scope.projectId),
        eq(secrets.ownerId, scope.ownerId),
        eq(secrets.serviceId, scope.serviceId),
        eq(secrets.environmentId, scope.environmentId),
        eq(secrets.name, name),
        isNull(secrets.revokedAt),
        isNull(versions.consumer),
      ),
    );
  if (!row && initialize) {
    const material = Redacted.make(
      Buffer.from(randomBytes(32).toString("hex")),
    );
    try {
      const [created] = await tx
        .insert(secrets)
        .values({ ...scope, name })
        .returning();
      if (!created) throw new SecretError({ status: 503 });
      const secret = { ...created, keyVersion: 1, consumer: null };
      const ciphertext = seal(secret, root, material);
      await tx.insert(versions).values({
        secretId: secret.id,
        version: 1,
        keyVersion: 1,
        ciphertext,
      });
      const event = await audit(tx, scope, "create", secret, actor);
      await custody.save(secret, event, ciphertext);
      return material;
    } catch (error) {
      dispose(material);
      throw error;
    }
  }
  if (!row) throw new SecretError({ status: 409 });
  const secret = {
    ...row.secret,
    consumer: null,
    keyVersion: row.version.keyVersion,
  };
  await custody.requireCurrent(secret, row.version.ciphertext);
  await audit(tx, scope, "verify", secret, actor);
  return recover(secret, root, row.version.ciphertext);
}

async function currentVersion(
  tx: Transaction,
  scope: Scope,
  reference: Reference,
  custody: SecretCustody["Service"],
) {
  const [row] = await tx
    .select({ secret: secrets, version: versions })
    .from(secrets)
    .innerJoin(
      versions,
      and(
        eq(secrets.id, versions.secretId),
        eq(secrets.version, versions.version),
      ),
    )
    .where(and(owned(scope), eq(secrets.id, reference.id)))
    .for("share");
  if (!row) throw new SecretError({ status: 404 });
  if (row.secret.revokedAt || row.secret.version !== reference.version) {
    throw new SecretError({ status: 409 });
  }
  const secret = {
    ...row.secret,
    consumer: row.version.consumer,
    keyVersion: row.version.keyVersion,
  };
  await custody.requireCurrent(secret, row.version.ciphertext);
  return { secret, ciphertext: row.version.ciphertext };
}

type CheckOperation = Readonly<Scope & Reference & { operationId: string }>;
type Take = (
  operationId: string,
) => Promise<Redacted.Redacted<Buffer> | undefined>;
type Receiver = (operation: CheckOperation, take: Take) => Promise<void>;

// An owner check always ends in management.
const verify: Receiver = async (operation, take) => {
  const material = await take(operation.operationId);
  if (!material || !Redacted.value(material).length) {
    throw new SecretError({ status: 503 });
  }
};

export class SecretChecks extends Context.Service<
  SecretChecks,
  Record<PrivateConsumer | "unbound", Receiver>
>()("web/services/SecretChecks") {
  static readonly verifier = {
    build: verify,
    runtime: verify,
    job: verify,
    unbound: verify,
  };
  static readonly layer = Layer.succeed(SecretChecks, SecretChecks.verifier);
}

const checkSecret = Effect.fnUntraced(function* (
  target: Target,
  ownerId: string,
  command: Extract<typeof SecretCommand.Type, { action: "check" | "verify" }>,
) {
  const root = yield* SecretRoot;
  const custody = yield* SecretCustody;
  const checks = yield* SecretChecks;
  let pending: Redacted.Redacted<Buffer> | undefined;
  let available = true;
  const release = Effect.sync(() => {
    available = false;
    if (pending) dispose(pending);
    pending = undefined;
  });

  const admit = withService(target, ownerId, async (tx, scope, kind) => {
    if (command.environmentId !== scope.environmentId) {
      throw new SecretError({ status: 404 });
    }
    const { secret, ciphertext } = await currentVersion(
      tx,
      scope,
      command,
      custody,
    );
    const expected = command.action === "check" ? command.consumer : null;
    if (
      secret.consumer !== expected ||
      (secret.consumer && !allowedConsumers(kind).includes(secret.consumer))
    ) {
      throw new SecretError({ status: 404 });
    }
    // Authenticate under the ownership lock. A failed audit or COMMIT
    // must discard the bytes without calling a receiver.
    const value = recover(secret, root, ciphertext);
    pending = value;
    const operationId = await audit(tx, scope, "verify", secret);
    const operation = Object.freeze({
      ...scope,
      id: secret.id,
      version: secret.version,
      operationId,
    });
    return {
      operation,
      receive: checks[secret.consumer ?? "unbound"],
      ciphertext,
    };
  });

  // Only committed audit IDs can open a one-use handoff. A receiver cannot
  // select another version, replay it or leave a readable handle behind.
  return yield* Effect.acquireUseRelease(
    admit.pipe(Effect.onError(() => release)),
    ({ operation, receive, ciphertext }) =>
      Effect.tryPromise({
        try: async () => {
          let delivered = false;
          const take: Take = async (id) => {
            if (!available || id !== operation.operationId) return;
            available = false;
            // The receiver may have waited since the audit committed. Claim
            // once, then recheck the exact binding under current ownership.
            await database.transaction(async (tx) => {
              const { scope, kind } = await authorize(tx, target, ownerId);
              if (scope.environmentId !== operation.environmentId)
                throw new SecretError({ status: 404 });
              const current = await currentVersion(
                tx,
                scope,
                operation,
                custody,
              );
              const consumer = current.secret.consumer;
              if (
                current.ciphertext !== ciphertext ||
                (consumer && !allowedConsumers(kind).includes(consumer))
              ) {
                throw new SecretError({ status: 409 });
              }
            });
            if (!pending) return;
            delivered = true;
            return pending;
          };
          await receive(operation, take);
          if (!delivered) throw new SecretError({ status: 503 });
        },
        catch: () => new SecretError({ status: 503 }),
      }),
    () => release,
  );
});

type SaveCommand = Extract<
  typeof SecretCommand.Type,
  { action: "create" | "update" | "bind" | "rotate" }
>;

// lockProject serializes both namespaces. A public edit must never resolve a
// private reference, even when the name or ID is supplied by a stale client.
async function requireUnusedName(
  tx: Transaction,
  scope: Scope,
  table: typeof secrets | typeof config,
  name: string,
) {
  const [existing] = await tx
    .select({ id: table.id })
    .from(table)
    .where(and(owned(scope, table), eq(table.name, name)));
  if (existing) throw new SecretError({ status: 409 });
}

async function savePublic(
  tx: Transaction,
  scope: Scope,
  command: Extract<
    typeof SecretCommand.Type,
    { action: "createPublic" | "updatePublic" }
  >,
) {
  if (command.action === "createPublic") {
    await requireUnusedName(tx, scope, secrets, command.name);
    const [created] = await tx
      .insert(config)
      .values({ ...scope, name: command.name, value: command.value })
      .onConflictDoNothing()
      .returning({ id: config.id });
    if (!created) throw new SecretError({ status: 409 });
    return;
  }
  const [saved] = await tx
    .update(config)
    .set({ value: command.value, version: command.version + 1 })
    .where(
      and(
        owned(scope, config),
        eq(config.id, command.id),
        eq(config.version, command.version),
      ),
    )
    .returning({ id: config.id });
  if (!saved) throw new SecretError({ status: 409 });
}

async function saveVersion(
  tx: Transaction,
  scope: Scope,
  command: SaveCommand,
  root: Roots,
  custody: SecretCustody["Service"],
) {
  if (command.action === "create") {
    await requireUnusedName(tx, scope, config, command.name);
    const [created] = await tx
      .insert(secrets)
      .values({ ...scope, name: command.name })
      .onConflictDoNothing()
      .returning();
    if (!created) throw new SecretError({ status: 409 });
    const secret = {
      ...created,
      consumer: command.consumer ?? null,
      keyVersion: 1,
    };
    return { secret, ciphertext: seal(secret, root, command.value) };
  }

  // Never silently advance past a copied envelope or a mismatched root.
  const current = await currentVersion(tx, scope, command, custody);
  const previous = recover(current.secret, root, current.ciphertext);
  try {
    const consumer =
      command.action === "bind" ? command.consumer : current.secret.consumer;
    const [updated] = await tx
      .update(secrets)
      .set({ version: command.version + 1 })
      .where(
        and(
          owned(scope),
          eq(secrets.id, command.id),
          eq(secrets.version, command.version),
        ),
      )
      .returning();
    if (!updated) throw new SecretError({ status: 409 });
    const keyVersion =
      command.action === "rotate"
        ? current.secret.keyVersion + 1
        : current.secret.keyVersion;
    const secret = { ...updated, consumer, keyVersion };
    const value = command.action === "update" ? command.value : previous;
    return { secret, ciphertext: seal(secret, root, value) };
  } finally {
    dispose(previous);
  }
}

async function manageBackup(
  tx: Transaction,
  scope: Scope,
  kind: Kind,
  command: Extract<typeof SecretCommand.Type, { action: "recover" | "revoke" }>,
  root: Roots,
  custody: SecretCustody["Service"],
) {
  const [row] = await tx
    .select({ local: secrets, envelope: versions })
    .from(secrets)
    .leftJoin(
      versions,
      and(
        eq(secrets.id, versions.secretId),
        eq(secrets.version, versions.version),
      ),
    )
    .where(and(owned(scope), eq(secrets.id, command.id)));
  if (!row) throw new SecretError({ status: 404 });
  const { local, envelope } = row;
  // Pin both copies. A stale form that has never seen the newer backup
  // cannot revoke it, even if it matches the restored local version.
  const expectedVersion = command.backupVersion ?? command.version;
  if (
    local.revokedAt ||
    local.version !== command.version ||
    local.version > expectedVersion
  ) {
    throw new SecretError({ status: 409 });
  }
  const backup = await custody.backup(
    scope,
    local.id,
    local.name,
    expectedVersion,
  );
  // A compromised value must be revocable even when its local copy or
  // decryption key is lost. The independent record pins the consumer.
  if (command.action === "revoke") {
    await tx
      .update(secrets)
      .set({ version: backup.version, revokedAt: sql`statement_timestamp()` })
      .where(and(owned(scope), eq(secrets.id, local.id)));
    const event = await audit(tx, scope, "revoke", backup);
    return custody.revoke(backup, event);
  }
  if (
    envelope?.version === backup.version &&
    envelope.consumer === backup.consumer &&
    envelope.keyVersion === backup.keyVersion &&
    envelope.ciphertext === backup.ciphertext
  ) {
    throw new SecretError({ status: 409 });
  }
  if (
    (backup.consumer && !allowedConsumers(kind).includes(backup.consumer)) ||
    (backup.consumer === "build" && backup.name === buildCanaryName)
  ) {
    throw new SecretError({ status: 409 });
  }
  // Authenticate the exact current backup before repairing any records.
  dispose(recover(backup, root, backup.ciphertext));
  const { consumer, keyVersion, ciphertext, version } = backup;
  await tx
    .insert(versions)
    .values({
      secretId: local.id,
      version,
      keyVersion,
      consumer,
      ciphertext,
    })
    .onConflictDoUpdate({
      target: [versions.secretId, versions.version],
      set: { keyVersion, consumer, ciphertext },
    });
  await tx
    .update(secrets)
    .set({ version })
    .where(and(owned(scope), eq(secrets.id, local.id)));
  await audit(tx, scope, "recover", backup);
  return;
}

export const manageSecret = Effect.fnUntraced(function* (
  target: Target,
  ownerId: string,
  command: typeof SecretCommand.Type,
) {
  if (command.action === "verify" || command.action === "check") {
    return yield* checkSecret(target, ownerId, command);
  }

  const root = yield* SecretRoot;
  const custody = yield* SecretCustody;
  return yield* withService(target, ownerId, async (tx, scope, kind) => {
    if (command.environmentId !== scope.environmentId)
      throw new SecretError({ status: 404 });
    if (
      command.action === "createPublic" ||
      command.action === "updatePublic"
    ) {
      if (kind !== "frontend") throw new SecretError({ status: 400 });
      return savePublic(tx, scope, command);
    }
    if (command.action === "recover" || command.action === "revoke") {
      return manageBackup(tx, scope, kind, command, root, custody);
    }

    if (
      "consumer" in command &&
      command.consumer &&
      !allowedConsumers(kind).includes(command.consumer)
    ) {
      throw new SecretError({ status: 400 });
    }
    const { secret, ciphertext } = await saveVersion(
      tx,
      scope,
      command,
      root,
      custody,
    );
    if (secret.consumer === "build" && secret.name === buildCanaryName) {
      throw new SecretError({ status: 400 });
    }

    const [stored] = await tx
      .insert(versions)
      .values({
        secretId: secret.id,
        version: secret.version,
        keyVersion: secret.keyVersion,
        consumer: secret.consumer,
        ciphertext,
      })
      .returning({ version: versions.version });
    if (!stored) throw new SecretError({ status: 503 });
    const event = await audit(tx, scope, command.action, secret);
    await custody.save(secret, event, ciphertext);
  });
});

export function buildInputs(tx: Transaction, scope: Scope) {
  return boundInputs(tx, scope, "build");
}

async function boundInputs(
  tx: Transaction,
  scope: Scope,
  consumer: PrivateConsumer,
) {
  return tx
    .select({ id: secrets.id, version: secrets.version })
    .from(secrets)
    .innerJoin(
      versions,
      and(
        eq(secrets.id, versions.secretId),
        eq(secrets.version, versions.version),
      ),
    )
    .where(
      and(
        owned(scope),
        isNull(secrets.revokedAt),
        eq(versions.consumer, consumer),
      ),
    )
    .orderBy(secrets.id)
    .for("share");
}

// Only the private broker has a current execution claim. Commit the complete
// audit before releasing any byte, then recheck each exact binding and custody.
type ReceiveInputs<A> = (
  inputs: ReadonlyMap<string, Buffer>,
  signal: AbortSignal,
  verifyCustody: () => Promise<void>,
) => Promise<A>;

export const withBuildInputs = Effect.fnUntraced(function* <A>(
  scope: ExecutionCommand,
  receive: ReceiveInputs<A>,
) {
  const { claimBuild } = yield* Effect.promise(
    () => import("./publication/authority"),
  );
  return yield* withInputs(
    scope,
    "build",
    (tx, initial) => claimBuild(tx, scope, initial),
    receive,
  );
});

// The peer identity comes from the private transport. A copied command,
// an already-running guest or a later generation grants no read capability.
export const withGuestInputs = Effect.fnUntraced(function* (
  input: ExecutionCommand,
  peerPublicKey: string,
  receive: (
    inputs: ReadonlyMap<string, Buffer>,
    signal: AbortSignal,
  ) => Promise<void>,
) {
  const scope = yield* Effect.try({
    try: () => decodeExecution(input),
    catch: () => new SecretError({ status: 404 }),
  });
  const consumer = isTaskWorkload(scope.workload) ? "job" : "runtime";
  const { authorizeGuest } = yield* Effect.promise(
    () => import("./publication/image-broker"),
  );
  return yield* withInputs(
    scope,
    consumer,
    async (tx, initial) => {
      const { run } = await authorizeGuest(tx, scope, peerPublicKey);
      if (initial) {
        // Consume the handoff in the same commit as the audit, including
        // an empty set. A lost delivery requires a fresh execution.
        const issued = await tx
          .update(starts)
          .set({ execution: { ...run, guestInputsIssued: true } })
          .where(
            and(
              eq(starts.ownerId, scope.ownerId),
              eq(starts.requestId, scope.requestId),
              sql`${starts.execution}->'guestInputsIssued' is null`,
            ),
          )
          .returning({ id: starts.requestId });
        if (issued.length !== 1) throw new SecretError({ status: 409 });
      } else if (!run.guestInputsIssued) throw new SecretError({ status: 409 });
      return boundInputs(tx, scope, consumer);
    },
    async (inputs, signal, verify) => {
      await verify();
      signal.throwIfAborted();
      await receive(inputs, signal);
    },
  );
});

const withInputs = Effect.fnUntraced(function* <A>(
  scope: ExecutionCommand,
  consumer: PrivateConsumer,
  claim: (
    tx: Transaction,
    initial: boolean,
  ) => Promise<readonly { id: string; version: number }[]>,
  receive: ReceiveInputs<A>,
) {
  const custody = yield* SecretCustody;
  const root = yield* SecretRoot;
  const material = new Map<string, Redacted.Redacted<Buffer>>();
  const checks: (() => Promise<void>)[] = [];
  let audited: string | undefined;
  return yield* joinedRequest({
    try: async (signal) => {
      async function access(initial: boolean) {
        await database.transaction(async (tx) => {
          const { scope: current, kind } = await authorize(
            tx,
            scope,
            scope.ownerId,
          );
          if (
            current.environmentId !== scope.environmentId ||
            !allowedConsumers(kind).includes(consumer)
          )
            throw new SecretError({ status: 404 });
          const inputs = await claim(tx, initial);
          const identity = JSON.stringify(
            inputs.map((item) => [item.id, item.version]),
          );
          if (initial) audited = identity;
          else if (audited !== identity) throw new SecretError({ status: 409 });
          for (const item of inputs) {
            const { secret, ciphertext } = await currentVersion(
              tx,
              current,
              item,
              custody,
            );
            if (
              secret.consumer !== consumer ||
              !Schema.is(name)(secret.name) ||
              material.has(secret.name)
            )
              throw new SecretError({ status: 409 });
            if (initial) {
              await audit(
                tx,
                current,
                consumer,
                secret,
                consumer === "build" ? "Build worker" : "Runtime controller",
              );
            } else {
              material.set(secret.name, recover(secret, root, ciphertext));
              // Independent custody can advance before the application
              // transaction commits or after a point-in-time restore.
              checks.push(() => custody.requireCurrent(secret, ciphertext));
            }
          }
        });
      }
      try {
        await access(true);
        await access(false);
        signal.throwIfAborted();
        return await receive(
          new Map(
            [...material].map(([key, value]) => [key, Redacted.value(value)]),
          ),
          signal,
          async () => {
            for (const verify of checks) await verify();
          },
        );
      } finally {
        for (const value of material.values()) dispose(value);
      }
    },
    catch: () => new SecretError({ status: 503 }),
  });
});
