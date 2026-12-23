import { sql } from "drizzle-orm";
import {
  index,
  integer,
  pgEnum,
  pgTable,
  serial,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { ResourceStatus, timestampDefault } from "../common";

export const Projects = pgTable("Projects", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  userId: text("userId").notNull(),
  resourceStatus: ResourceStatus(),
  createdAt: timestampDefault("createdAt"),
  createdBy: text("createdBy").notNull(),
  modifiedAt: timestampDefault("modifiedAt", { frequent: true }),
  modifiedBy: text("modifiedBy"),
});

export const ServiceKind = pgEnum("ServiceKind", [
  "frontend",
  "backend",
  "database",
  "job",
]);

export const ProjectServices = pgTable(
  "ProjectServices",
  {
    id: uuid().primaryKey().defaultRandom(),
    projectId: integer()
      .notNull()
      .references(() => Projects.id),
    kind: ServiceKind().notNull(),
    name: text().notNull(),
    createdAt: timestampDefault("createdAt"),
    createdBy: text().notNull(),
  },
  (service) => [
    index("project_services_by_owner").on(service.projectId, service.createdBy),
    uniqueIndex("project_singleton_service")
      .on(service.projectId, service.kind)
      .where(sql`${service.kind} <> 'job'`),
  ],
);
