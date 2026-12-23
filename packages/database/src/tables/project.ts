import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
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
  // Production is mandatory and has exactly the lifetime of its project.
  productionEnvironmentId: uuid().defaultRandom().notNull().unique(),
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

export type ServiceSource = {
  repoId: number;
  repository: string;
  // Null follows the repository default, even if its name changes later.
  branch: string | null;
  resolvedBranch: string;
  commit: string;
  rootDirectory: string;
  installCommand: string;
  buildCommand: string;
  startCommand: string;
};

export const ProjectServices = pgTable(
  "ProjectServices",
  {
    id: uuid().primaryKey().defaultRandom(),
    projectId: integer()
      .notNull()
      .references(() => Projects.id),
    kind: ServiceKind().notNull(),
    name: text().notNull(),
    source: jsonb().$type<ServiceSource>(),
    createdAt: timestampDefault("createdAt"),
    createdBy: text().notNull(),
  },
  (service) => [
    check(
      "project_code_service_source",
      sql`${service.kind} <> 'database' OR ${service.source} IS NULL`,
    ),
    index("project_services_by_owner").on(service.projectId, service.createdBy),
    uniqueIndex("project_singleton_service")
      .on(service.projectId, service.kind)
      .where(sql`${service.kind} <> 'job'`),
  ],
);
