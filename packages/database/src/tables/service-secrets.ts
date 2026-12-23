import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { timestampDefault } from "../common";
import { Projects, ProjectServices } from "./project";

export const ServiceSecrets = pgTable(
  "ServiceSecrets",
  {
    id: uuid().primaryKey().defaultRandom(),
    ownerId: text().notNull(),
    projectId: integer()
      .notNull()
      .references(() => Projects.id),
    serviceId: uuid()
      .notNull()
      .references(() => ProjectServices.id),
    environmentId: uuid().notNull(),
    name: text().notNull(),
    version: integer().notNull().default(1),
  },
  (secret) => [
    unique("service_secret_name").on(
      secret.serviceId,
      secret.environmentId,
      secret.name,
    ),
    check("positive_secret_version", sql`${secret.version} > 0`),
  ],
);

export const ServiceSecretVersions = pgTable(
  "ServiceSecretVersions",
  {
    secretId: uuid()
      .notNull()
      .references(() => ServiceSecrets.id, { onDelete: "cascade" }),
    version: integer().notNull(),
    keyVersion: integer().notNull(),
    ciphertext: text().notNull(),
    createdAt: timestampDefault("createdAt"),
  },
  (entry) => [
    primaryKey({ columns: [entry.secretId, entry.version] }),
    check(
      "positive_secret_versions",
      sql`${entry.version} > 0 AND ${entry.keyVersion} > 0`,
    ),
  ],
);

// Keep security events after disposable data is removed. Never store a
// submitted value, secret name, envelope or key in the audit record.
export const SecretAccessEvents = pgTable(
  "SecretAccessEvents",
  {
    id: uuid().primaryKey().defaultRandom(),
    actorId: text().notNull(),
    projectId: integer().notNull(),
    serviceId: uuid().notNull(),
    environmentId: uuid().notNull(),
    secretId: uuid(),
    version: integer(),
    keyVersion: integer(),
    action: text({ enum: ["list", "create", "update", "verify"] }).notNull(),
    createdAt: timestampDefault("createdAt"),
  },
  (event) => [
    index("secret_access_history").on(event.secretId, event.createdAt),
  ],
);
