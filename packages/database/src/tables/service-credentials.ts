import { sql } from "drizzle-orm";
import {
  check,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { AppEnv } from "../enums";
import { Apps } from "./apps";
import { Projects } from "./project";

export const ServiceClientCredentials = pgTable(
  "ServiceClientCredentials",
  {
    id: uuid().primaryKey().defaultRandom(),
    ownerId: text().notNull(),
    projectId: integer()
      .notNull()
      .references(() => Projects.id, { onDelete: "cascade" }),
    serviceId: integer()
      .notNull()
      .references(() => Apps.id, { onDelete: "cascade" }),
    environment: AppEnv().notNull(),
    operation: text().notNull(),
    verifier: text().notNull(),
    issuedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    rotatedAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    lastUsedAt: timestamp({ withTimezone: true }),
    revokedAt: timestamp({ withTimezone: true }),
  },
  (credential) => [
    unique("client_scope").on(
      credential.serviceId,
      credential.projectId,
      credential.ownerId,
      credential.environment,
      credential.operation,
    ),
    check("client_environment", sql`${credential.environment} = 'production'`),
    check("client_operation", sql`${credential.operation} = 'status'`),
    check("client_verifier", sql`${credential.verifier} ~ '^[a-f0-9]{64}$'`),
    check(
      "client_lifetime",
      sql`${credential.expiresAt} > ${credential.issuedAt} AND ${credential.expiresAt} <= ${credential.issuedAt} + interval '720 hours'`,
    ),
  ],
);
