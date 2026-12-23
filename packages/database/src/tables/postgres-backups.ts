import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { Projects, ProjectServices } from "./project";
import { ResourceStarts } from "./resource-starts";

export type PostgresArchive = {
  keyVersion: string;
  length: number;
  bytes: number;
  sha256: string;
};

const milliseconds = () => bigint({ mode: "number" });

export const PostgresBackups = pgTable(
  "PostgresBackups",
  {
    id: uuid().primaryKey().defaultRandom(),
    submissionId: uuid(),
    ownerId: text().notNull(),
    projectId: integer()
      .notNull()
      .references(() => Projects.id),
    serviceId: uuid()
      .notNull()
      .references(() => ProjectServices.id),
    environmentId: uuid().notNull(),
    requestId: uuid().notNull(),
    executionId: uuid().notNull(),
    volumeId: uuid().notNull(),
    kind: text({ enum: ["manual", "scheduled"] }).notNull(),
    state: text({
      enum: [
        "queued",
        "writing",
        "verified",
        "checking",
        "unavailable",
        "failed",
        "removing",
        "expired",
      ],
    }).notNull(),
    failure: text({ enum: ["archive", "space"] }),
    createdAt: milliseconds().notNull(),
    verifiedAt: milliseconds(),
    expiresAt: milliseconds().notNull(),
    pinned: boolean().notNull().default(false),
    manifest: jsonb().$type<PostgresArchive>(),
    // Includes in-flight object reservations until removal is acknowledged.
    bytes: bigint({ mode: "number" }).notNull().default(0),
  },
  (row) => [
    foreignKey({
      columns: [row.ownerId, row.requestId],
      foreignColumns: [ResourceStarts.ownerId, ResourceStarts.requestId],
    }),
    uniqueIndex("backup_submission").on(row.ownerId, row.submissionId),
    index("volume_backups").on(row.ownerId, row.volumeId, row.createdAt),
    check("backup_kind", sql`${row.kind} in ('manual','scheduled')`),
    check(
      "backup_state",
      sql`${row.state} in ('queued','writing','verified','checking','unavailable','failed','removing','expired')`,
    ),
    check(
      "backup_reservation",
      sql`${row.bytes} >= 0 AND
    (${row.bytes}=0 OR (${row.manifest} IS NOT NULL AND ${row.bytes}=(${row.manifest}->>'bytes')::bigint))
    AND (${row.state} NOT IN ('verified','checking','unavailable') OR (${row.bytes}>0 AND ${row.verifiedAt} IS NOT NULL))`,
    ),
  ],
);
