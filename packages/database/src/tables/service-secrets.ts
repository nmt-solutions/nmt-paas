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
import { timestamp, timestampDefault } from "../common";
import { Projects, ProjectServices } from "./project";

const consumers = ["build", "runtime", "job"] as const;

// The browser-facing projection never needs to join the encrypted store.
export const FrontendConfiguration = pgTable(
  "FrontendConfiguration",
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
    value: text().notNull(),
    version: integer().notNull().default(1),
  },
  (item) => [
    unique("frontend_configuration_name").on(
      item.serviceId,
      item.environmentId,
      item.name,
    ),
    check("positive_configuration_version", sql`${item.version} > 0`),
  ],
);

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
    revokedAt: timestamp("revokedAt"),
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
    consumer: text({ enum: consumers }),
    ciphertext: text().notNull(),
    createdAt: timestampDefault("createdAt"),
  },
  (entry) => [
    primaryKey({ columns: [entry.secretId, entry.version] }),
    check(
      "private_consumer",
      sql`${entry.consumer} IN ('build', 'runtime', 'job')`,
    ),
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
    consumer: text({ enum: consumers }),
    action: text({
      enum: [
        "list",
        "create",
        "update",
        "verify",
        "build",
        "runtime",
        "job",
        "bind",
        "rotate",
        "revoke",
        "recover",
      ],
    }).notNull(),
    createdAt: timestampDefault("createdAt"),
  },
  (event) => [
    index("secret_access_history").on(event.secretId, event.createdAt),
  ],
);
