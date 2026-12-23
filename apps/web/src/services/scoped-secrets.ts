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
  ProjectServices,
  SecretAccessEvents,
  ServiceSecrets as secrets,
  ServiceSecretVersions as versions,
} from "@repo/database/schema";
import { lockProject, ProjectUnavailable } from "./project-definitions";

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
export const SecretCommand = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("create"),
    environmentId: uuid,
    name: Schema.String.check(
      Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/),
    ),
    value,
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

type Secret = typeof secrets.$inferSelect;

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
      "service-verification",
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
  input: Redacted.Redacted<string>,
) {
  const { key, aad } = encryptionContext(secret, root);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad);
  const encrypted = cipher.update(Redacted.value(input), "utf8");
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
  const value = Buffer.concat([
    decipher.update(bytes.subarray(12, -16)),
    decipher.final(),
  ]);
  return Redacted.make(value.toString("utf8"));
}

function owned(scope: Scope) {
  return and(
    eq(secrets.ownerId, scope.ownerId),
    eq(secrets.projectId, scope.projectId),
    eq(secrets.serviceId, scope.serviceId),
    eq(secrets.environmentId, scope.environmentId),
  );
}

async function authorize(
  tx: Transaction,
  target: Target,
  ownerId: string,
): Promise<Scope> {
  const project = await lockProject(tx, ownerId, target.projectId);
  const [service] = await tx
    .select({ id: ProjectServices.id })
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
    projectId: project.id,
    serviceId: service.id,
    environmentId: project.environmentId,
    ownerId,
  };
}

function withService<A>(
  target: Target,
  ownerId: string,
  run: (tx: Transaction, scope: Scope) => Promise<A>,
) {
  return Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const scope = await authorize(tx, target, ownerId);
        return run(tx, scope);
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
    })
    .returning({ id: SecretAccessEvents.id });
  if (!event) throw new SecretError({ status: 503 });
}

export function listSecrets(target: Target, ownerId: string) {
  return withService(target, ownerId, async (tx, scope) => {
    const items = await tx
      .select({ id: secrets.id, name: secrets.name, version: secrets.version })
      .from(secrets)
      .where(owned(scope))
      .orderBy(secrets.name);
    await audit(tx, scope, "list");
    return { environmentId: scope.environmentId, items };
  });
}

export type SecretList = Effect.Success<ReturnType<typeof listSecrets>>;

type Reference = Pick<Secret, "id" | "version">;
type Consumer = Scope & { kind: "service-verification" };

async function currentVersion(
  tx: Transaction,
  scope: Scope,
  reference: Reference,
  root: Redacted.Redacted<string>,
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

  const value = recover(row.secret, root, row.version.ciphertext);
  return { secret: row.secret, value };
}

// Only the server-side verifier consumes a value. The console derives its
// authority from the authenticated session and never serializes this result.
export const readSecret = Effect.fnUntraced(function* (
  consumer: Consumer,
  reference: Reference,
) {
  const root = yield* SecretRoot;
  return yield* withService(consumer, consumer.ownerId, async (tx, scope) => {
    if (
      consumer.kind !== "service-verification" ||
      consumer.environmentId !== scope.environmentId
    ) {
      throw new SecretError({ status: 404 });
    }
    const { secret, value } = await currentVersion(tx, scope, reference, root);
    await audit(tx, scope, "verify", secret);
    return value;
  });
});

type SaveCommand = Exclude<typeof SecretCommand.Type, { action: "verify" }>;

async function saveVersion(
  tx: Transaction,
  scope: Scope,
  command: SaveCommand,
  root: Redacted.Redacted<string>,
) {
  if (command.action === "create") {
    const [created] = await tx
      .insert(secrets)
      .values({ ...scope, name: command.name })
      .onConflictDoNothing()
      .returning();
    if (!created) throw new SecretError({ status: 409 });
    return created;
  }

  // Never silently advance past a copied envelope or a mismatched root.
  const current = await currentVersion(tx, scope, command, root);
  Redacted.wipeUnsafe(current.value);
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
  return updated;
}

export const manageSecret = Effect.fnUntraced(function* (
  target: Target,
  ownerId: string,
  command: typeof SecretCommand.Type,
) {
  if (command.action === "verify") {
    const value = yield* readSecret(
      {
        ...target,
        ownerId,
        environmentId: command.environmentId,
        kind: "service-verification",
      },
      command,
    );
    Redacted.wipeUnsafe(value);
    return;
  }

  const root = yield* SecretRoot;
  return yield* withService(target, ownerId, async (tx, scope) => {
    if (command.environmentId !== scope.environmentId)
      throw new SecretError({ status: 404 });
    const secret = await saveVersion(tx, scope, command, root);

    const [stored] = await tx
      .insert(versions)
      .values({
        secretId: secret.id,
        version: secret.version,
        keyVersion,
        ciphertext: seal(secret, root, command.value),
      })
      .returning({ version: versions.version });
    if (!stored) throw new SecretError({ status: 503 });
    await audit(tx, scope, command.action, secret);
  });
});
