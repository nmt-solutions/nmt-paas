import "server-only";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Client, type QueryResultRow } from "pg";
import type { ServiceSecrets } from "@repo/database/schema";
import type { PrivateConsumer } from "../utils/secret-consumers";

export class SecretError extends Schema.TaggedError<SecretError>()(
  "SecretError",
  {
    status: Schema.Literals([400, 404, 409, 503]),
  },
) {}

type Scope = Pick<
  typeof ServiceSecrets.$inferSelect,
  "ownerId" | "projectId" | "serviceId" | "environmentId"
>;
export type Secret = typeof ServiceSecrets.$inferSelect & {
  consumer: PrivateConsumer | null;
  keyVersion: number;
};

function identity(scope: Scope) {
  return [scope.ownerId, scope.projectId, scope.serviceId, scope.environmentId];
}

const scopeWhere = `"ownerId" = $1 AND "projectId" = $2 AND "serviceId" = $3 AND "environmentId" = $4`;

// Connect on the first private operation. Public frontend configuration
// does not require custody, even during a recovery database outage.
function session() {
  let client: Client | undefined;
  let closed = false;
  return {
    async query<Row extends QueryResultRow>(
      statement: string,
      values: unknown[],
    ) {
      if (closed) throw new SecretError({ status: 503 });
      if (!client) {
        const connectionString = process.env.SECRET_AUTHORITY_DATABASE_URL;
        if (!connectionString) throw new SecretError({ status: 503 });
        client = new Client({
          connectionString,
          connectionTimeoutMillis: 5000,
          query_timeout: 5000,
        });
        // A socket can close between the audit and the one-use handoff.
        // pg rejects subsequent queries on the failed connection.
        client.on("error", () => {
          closed = true;
        });
        await client.connect();
      }
      return client.query<Row>(statement, values);
    },
    async close() {
      closed = true;
      await client?.end().catch(() => undefined);
    },
  };
}

function authority(client: ReturnType<typeof session>) {
  return {
    async retireCopies(
      approval: { id: string; projectId: number; ownerId: string },
      environmentId: string,
      items: { id: string; serviceId: string; version: number }[],
      serviceId?: string,
    ) {
      // Reconcile the entire approved set before changing any row. A retry
      // after a lost application commit also accepts existing tombstones.
      const result = await client.query<{ complete: boolean }>(
        `WITH inventory AS (
           SELECT id, "serviceId", version, "revokedAt" FROM "SecretAuthority"
           WHERE "projectId" = $2 AND "ownerId" = $3 AND "environmentId" = $4
             AND ($7::uuid IS NULL OR "serviceId" = $7::uuid)
           FOR UPDATE
         ), approved AS (
           SELECT a.id FROM inventory a
           JOIN jsonb_to_recordset($1::jsonb) s(id uuid, "serviceId" uuid, version integer)
             ON a.id = s.id AND a."serviceId" = s."serviceId" AND a.version = s.version
         ), verified AS (
           SELECT (SELECT count(*) FROM approved) = $6 AND NOT EXISTS (
             SELECT 1 FROM inventory
             WHERE "revokedAt" IS NULL AND id NOT IN (SELECT id FROM approved)
           ) AS complete
         ), retired AS (
           UPDATE "SecretAuthority" SET ciphertext = NULL,
             "operationId" = CASE WHEN "revokedAt" IS NULL THEN $5 ELSE "operationId" END,
             "revokedAt" = COALESCE("revokedAt", statement_timestamp())
           WHERE id IN (SELECT id FROM approved) AND (SELECT complete FROM verified)
           RETURNING id
         )
         SELECT complete AND (SELECT count(*) FROM retired) = $6 AS complete FROM verified`,
        [
          JSON.stringify(items),
          approval.projectId,
          approval.ownerId,
          environmentId,
          approval.id,
          items.length,
          serviceId ?? null,
        ],
      );
      if (!result.rows[0]?.complete) throw new SecretError({ status: 409 });
    },
    async postgresAccess(
      scope: Scope,
      volumeId: string,
      executionId: string,
      consumer: { id: string; digest: string },
      change?: { version: number; addresses: readonly string[] },
    ) {
      const values: unknown[] = [
        ...identity(scope),
        `@postgres/${volumeId}/consumer`,
        executionId,
        consumer.id,
        consumer.digest,
      ];
      const active = `SELECT id FROM "SecretAuthority" WHERE ${scopeWhere}
        AND name=$5 AND "revokedAt" IS NULL AND version=1 AND consumer IS NULL
        AND id=$7 AND "keyVersion"=1 AND encode(sha256(convert_to(ciphertext,'UTF8')), 'hex')=$8`;
      let statement = `SELECT coalesce(version,0) AS version, coalesce(addresses,'{}') AS addresses
        FROM (${active}) a LEFT JOIN "PostgresAccess" p ON p."secretId"=a.id AND p."executionId"=$6`;
      if (change) {
        values.push(change.addresses);
        if (change.version === 0) {
          statement = `INSERT INTO "PostgresAccess" ("secretId","executionId",version,addresses)
            SELECT id,$6,1,$9 FROM (${active}) a ON CONFLICT DO NOTHING RETURNING version,addresses`;
        } else {
          values.push(change.version);
          statement = `UPDATE "PostgresAccess" SET version=version+1,addresses=$9,"changedAt"=statement_timestamp()
            WHERE "secretId"=(${active}) AND "executionId"=$6 AND version=$10 RETURNING version,addresses`;
        }
      }
      const result = await client.query<{
        version: number;
        addresses: string[];
      }>(statement, values);
      if (result.rows.length !== 1) throw new SecretError({ status: 409 });
      return result.rows[0]!;
    },
    async exposure(
      scope: Scope,
      secretId: string,
      version: number,
      artifactId: string,
      directory: string,
    ) {
      const { rows } = await client.query<{
        id: string;
        digest: string;
        removedAt: Date | null;
      }>(
        `UPDATE "ApprovedSecretExposures" e
         SET "startedAt" = COALESCE("startedAt", statement_timestamp())
         WHERE e.id = $5 AND e."secretId" = $6 AND e.version = $7 AND e.directory = $8
           AND EXISTS (
             SELECT 1 FROM "SecretAuthority" a WHERE ${scopeWhere} AND a.id = e."secretId"
               AND (a.version > e.version OR (a.version = e.version AND a."revokedAt" IS NOT NULL))
           )
         RETURNING e.id, e.digest, e."removedAt"`,
        [...identity(scope), artifactId, secretId, version, directory],
      );
      const approval = rows[0];
      if (!approval) throw new SecretError({ status: 404 });
      return approval;
    },
    async removed(id: string) {
      const result = await client.query(
        `UPDATE "ApprovedSecretExposures" SET "removedAt" = statement_timestamp()
         WHERE id = $1 AND "startedAt" IS NOT NULL AND "removedAt" IS NULL`,
        [id],
      );
      if (result.rowCount !== 1) throw new SecretError({ status: 409 });
    },
    async list(scope: Scope) {
      const { rows } = await client.query<Secret & { digest: string | null }>(
        `SELECT id, name, version, "keyVersion", consumer, "revokedAt",
           encode(sha256(convert_to(ciphertext, 'UTF8')), 'hex') AS digest
         FROM "SecretAuthority" WHERE ${scopeWhere}`,
        identity(scope),
      );
      return new Map(rows.map((row) => [row.id, row]));
    },
    async backup(scope: Scope, id: string, name: string, version: number) {
      const { rows } = await client.query<Secret & { ciphertext: string }>(
        `SELECT * FROM "SecretAuthority" WHERE ${scopeWhere}
          AND id = $5 AND name = $6 AND version = $7 AND "revokedAt" IS NULL`,
        [...identity(scope), id, name, version],
      );
      const backup = rows[0];
      if (!backup) throw new SecretError({ status: 409 });
      return backup;
    },
    async requireCurrent(secret: Secret, ciphertext: string) {
      const result = await client.query(
        `SELECT 1 FROM "SecretAuthority" WHERE ${scopeWhere}
         AND id = $5 AND name = $6 AND version = $7 AND "keyVersion" = $8
         AND consumer IS NOT DISTINCT FROM $9 AND ciphertext = $10 AND "revokedAt" IS NULL`,
        [
          ...identity(secret),
          secret.id,
          secret.name,
          secret.version,
          secret.keyVersion,
          secret.consumer,
          ciphertext,
        ],
      );
      if (result.rowCount !== 1) throw new SecretError({ status: 409 });
    },
    // Commit the fence before the application transaction can expose its
    // change. A crash between commits must block both generations.
    async save(secret: Secret, operationId: string, ciphertext: string) {
      const params = [
        ...identity(secret),
        secret.id,
        secret.name,
        secret.version,
        secret.keyVersion,
        secret.consumer,
        operationId,
        ciphertext,
      ];
      const statement =
        secret.version === 1
          ? `INSERT INTO "SecretAuthority"
             ("ownerId","projectId","serviceId","environmentId",id,name,version,"keyVersion",consumer,"operationId",ciphertext)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`
          : `UPDATE "SecretAuthority"
           SET version = $7, "keyVersion" = $8, consumer = $9, "operationId" = $10, "changedAt" = statement_timestamp(), ciphertext = $11
           WHERE ${scopeWhere} AND id = $5 AND name = $6 AND version = $7::integer - 1 AND "revokedAt" IS NULL`;
      const result = await client.query(statement, params);
      if (result.rowCount !== 1) throw new SecretError({ status: 409 });
    },
    async revoke(secret: Secret, operationId: string) {
      const result = await client.query(
        `UPDATE "SecretAuthority" SET "revokedAt" = statement_timestamp(), "operationId" = $9, ciphertext = NULL
         WHERE ${scopeWhere} AND id = $5 AND name = $6 AND version = $7
         AND "keyVersion" = $8 AND "revokedAt" IS NULL`,
        [
          ...identity(secret),
          secret.id,
          secret.name,
          secret.version,
          secret.keyVersion,
          operationId,
        ],
      );
      if (result.rowCount !== 1) throw new SecretError({ status: 409 });
    },
  };
}

export class SecretCustody extends Context.Service<
  SecretCustody,
  ReturnType<typeof authority>
>()("web/services/SecretCustody") {
  static readonly layer = Layer.effect(
    SecretCustody,
    Effect.gen(function* () {
      const client = yield* Effect.acquireRelease(
        Effect.sync(session),
        (client) => Effect.promise(() => client.close()),
      );
      return authority(client);
    }),
  );
}
