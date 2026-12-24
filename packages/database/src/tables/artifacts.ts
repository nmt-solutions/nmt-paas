import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { Projects, ProjectServices } from "./project";

export const Artifacts = pgTable(
  "Artifacts",
  {
    id: uuid().primaryKey().defaultRandom(),
    ownerId: text().notNull(),
    projectId: integer()
      .notNull()
      .references(() => Projects.id),
    environmentId: uuid().notNull(),
    serviceId: uuid()
      .notNull()
      .references(() => ProjectServices.id),
    requestId: uuid().notNull(),
    runId: uuid(),
    executionId: uuid(),
    generation: integer(),
    name: text().notNull(),
    bytes: integer().notNull(),
    sha256: text().notNull(),
    createdAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    state: text({
      enum: [
        "reserved",
        "uploading",
        "ready",
        "failed",
        "unknown",
        "removing",
        "removed",
      ],
    }).notNull(),
  },
  (row) => [
    unique("artifact_request").on(row.ownerId, row.requestId),
    index("service_artifacts").on(row.serviceId, row.createdAt),
    check(
      "artifact_length",
      sql`${row.bytes} between 1 and 16000000 and ${row.sha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "artifact_execution",
      sql`num_nonnulls(${row.runId},${row.executionId},${row.generation}) in (0,3)`,
    ),
    check(
      "artifact_state",
      sql`${row.state} in ('reserved','uploading','ready','failed','unknown','removing','removed')`,
    ),
  ],
);

export const ArtifactGrants = pgTable(
  "ArtifactGrants",
  {
    verifier: text().primaryKey(),
    artifactId: uuid()
      .notNull()
      .references(() => Artifacts.id),
    action: text({ enum: ["read", "write"] }).notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (row) => [index("grant_expiry").on(row.expiresAt)],
);

export const ArtifactTransfers = pgTable(
  "ArtifactTransfers",
  {
    id: uuid().primaryKey().defaultRandom(),
    artifactId: uuid()
      .notNull()
      .references(() => Artifacts.id),
    ownerId: text().notNull(),
    monthStart: text().notNull(),
    bytes: integer().notNull(),
  },
  (row) => [index("artifact_outbound").on(row.ownerId, row.monthStart)],
);
