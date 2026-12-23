import "server-only";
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
import { database } from "@repo/database";
import { and, eq } from "@repo/database/drizzle-orm";
import {
  FrontendConfiguration as config,
  ProjectServices,
  SecretAccessEvents,
  ServiceSecrets as secrets,
  ServiceSecretVersions as versions,
} from "@repo/database/schema";
import { lockProject, ProjectUnavailable } from "./project-definitions";
import {
  allowedConsumers,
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
type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];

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
    action: Schema.Literal("verify"),
    ...reference,
  }),
  Schema.Struct({
    action: Schema.Literal("check"),
    ...reference,
    consumer: Schema.Literals(consumers),
  }),
]);

export class SecretError extends Schema.TaggedError<SecretError>()(
  "SecretError",
  {
    status: Schema.Literals([400, 404, 409, 503]),
  },
) {}

const keyVersion = 1;

export class SecretRoot extends Context.Service<
  SecretRoot,
  Redacted.Redacted<string>
>()("web/services/SecretRoot") {
  static readonly layer = Layer.sync(SecretRoot, () =>
    Redacted.make(process.env.ENV_ENCRYPTION_KEY ?? ""),
  );
}

type Secret = typeof secrets.$inferSelect & {
  consumer: PrivateConsumer | null;
};

function encryptionContext(secret: Secret, root: Redacted.Redacted<string>) {
  const hex = Redacted.value(root);
  if (!/^[0-9a-f]{64}$/i.test(hex)) {
    throw new SecretError({ status: 503 });
  }

  // A purpose-specific key keeps the legacy EnvVars and dispatch protocols
  // unchanged. The ordered tuple is reconstructed from the authorized row.
  const key = hkdfSync(
    "sha256",
    Buffer.from(hex, "hex"),
    "nmt/service-secrets",
    "aes-256-gcm/v1",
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
  root: Redacted.Redacted<string>,
  input: Redacted.Redacted<string | Buffer>,
) {
  const { key, aad } = encryptionContext(secret, root);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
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

function recover(
  secret: Secret,
  root: Redacted.Redacted<string>,
  ciphertext: string,
) {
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

async function audit(
  tx: Transaction,
  scope: Scope,
  action: typeof SecretAccessEvents.$inferInsert.action,
  secret?: Secret,
) {
  const { ownerId, ...target } = scope;
  const [event] = await tx
    .insert(SecretAccessEvents)
    .values({
      ...target,
      actorId: ownerId,
      action,
      secretId: secret?.id,
      version: secret?.version,
      keyVersion: secret && keyVersion,
      consumer: secret?.consumer,
    })
    .returning({ id: SecretAccessEvents.id });
  if (!event) throw new SecretError({ status: 503 });
  return event.id;
}

export function listSecrets(target: Target, ownerId: string) {
  return withService(target, ownerId, async (tx, scope, kind) => {
    const items = await tx
      .select({
        id: secrets.id,
        name: secrets.name,
        version: secrets.version,
        consumer: versions.consumer,
      })
      .from(secrets)
      .innerJoin(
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
    return { environmentId: scope.environmentId, kind, items, publicValues };
  });
}

export type SecretList = Effect.Success<ReturnType<typeof listSecrets>>;

type Reference = Pick<Secret, "id" | "version">;

async function currentVersion(
  tx: Transaction,
  scope: Scope,
  reference: Reference,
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
  if (row.secret.version !== reference.version) {
    throw new SecretError({ status: 409 });
  }
  if (row.version.keyVersion !== keyVersion) {
    throw new SecretError({ status: 503 });
  }

  const secret = { ...row.secret, consumer: row.version.consumer };
  return { secret, ciphertext: row.version.ciphertext };
}

type CheckOperation = Readonly<Scope & Reference & { operationId: string }>;
type Take = (operationId: string) => Redacted.Redacted<Buffer> | undefined;
type Receiver = (operation: CheckOperation, take: Take) => Promise<void>;

// Check is the only admitted operation for service definitions. Its receiver
// runs in management, with no workload launch or provider credentials.
const verify: Receiver = async (operation, take) => {
  const material = take(operation.operationId);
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
  const checks = yield* SecretChecks;
  let pending: Redacted.Redacted<Buffer> | undefined;
  let available = true;
  const release = Effect.sync(() => {
    available = false;
    if (pending) dispose(pending);
  });

  const admit = withService(target, ownerId, async (tx, scope, kind) => {
    if (command.environmentId !== scope.environmentId) {
      throw new SecretError({ status: 404 });
    }
    const { secret, ciphertext } = await currentVersion(tx, scope, command);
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
    return { operation, receive: checks[secret.consumer ?? "unbound"], value };
  });

  // Only committed audit IDs can open a one-use handoff. A receiver cannot
  // select another version, replay it or leave a readable handle behind.
  return yield* Effect.acquireUseRelease(
    admit.pipe(Effect.onError(() => release)),
    ({ operation, receive, value }) =>
      Effect.tryPromise({
        try: async () => {
          const take: Take = (id) => {
            if (!available || id !== operation.operationId) return;
            available = false;
            return value;
          };
          await receive(operation, take);
          if (available) throw new SecretError({ status: 503 });
        },
        catch: () => new SecretError({ status: 503 }),
      }),
    () => release,
  );
});

type SaveCommand = Extract<
  typeof SecretCommand.Type,
  { action: "create" | "update" | "bind" }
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
  root: Redacted.Redacted<string>,
) {
  if (command.action === "create") {
    await requireUnusedName(tx, scope, config, command.name);
    const [created] = await tx
      .insert(secrets)
      .values({ ...scope, name: command.name })
      .onConflictDoNothing()
      .returning();
    if (!created) throw new SecretError({ status: 409 });
    const secret = { ...created, consumer: command.consumer ?? null };
    return { secret, ciphertext: seal(secret, root, command.value) };
  }

  // Never silently advance past a copied envelope or a mismatched root.
  const current = await currentVersion(tx, scope, command);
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
    const secret = { ...updated, consumer };
    const value = command.action === "bind" ? previous : command.value;
    return { secret, ciphertext: seal(secret, root, value) };
  } finally {
    dispose(previous);
  }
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
    if (
      command.action !== "update" &&
      command.consumer &&
      !allowedConsumers(kind).includes(command.consumer)
    ) {
      throw new SecretError({ status: 400 });
    }
    const { secret, ciphertext } = await saveVersion(tx, scope, command, root);

    const [stored] = await tx
      .insert(versions)
      .values({
        secretId: secret.id,
        version: secret.version,
        keyVersion,
        consumer: secret.consumer,
        ciphertext,
      })
      .returning({ version: versions.version });
    if (!stored) throw new SecretError({ status: 503 });
    await audit(tx, scope, command.action, secret);
  });
});
