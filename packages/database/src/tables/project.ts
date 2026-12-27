import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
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
  nodeVersion?: string;
  installCommand: string;
  buildCommand: string;
  startCommand: string;
  port?: number;
};

export type ServiceHardware = {
  catalogVersion: string;
  profileId: string;
  cpuMillicores: number;
  memoryBytes: number;
  milliCu: number;
  storageBytes: number;
};

export type RetirementTarget = {
  requestId: string;
  workload: string;
  releaseId: string | null;
  identity: string | null;
};

export type ServiceRetirementTask =
  | RetirementTarget
  | { secrets: { id: string; version: number }[] };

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
    lastPushId: uuid(),
    hardware: jsonb().$type<ServiceHardware>(),
    hookHardware: jsonb().$type<ServiceHardware>(),
    jobApi: jsonb().$type<{
      environmentId: string;
      backendId: string;
      linked: boolean;
      revision: string;
    }>(),
    jobSettings: jsonb().$type<{
      revision: string;
      scope: string;
      consumers: string[];
      overrides: { taskId: string; hardware: ServiceHardware }[];
    }>(),
    retirement: jsonb().$type<{
      environmentId: string;
      pending: ServiceRetirementTask[];
    }>(),
    createdAt: timestampDefault("createdAt"),
    createdBy: text().notNull(),
  },
  (service) => [
    check(
      "only_jobs_have_api_dependencies",
      sql`${service.kind} = 'job' OR ${service.jobApi} IS NULL`,
    ),
    check(
      "only_jobs_have_task_settings",
      sql`${service.kind} = 'job' OR ${service.jobSettings} IS NULL`,
    ),
    check(
      "project_code_service_source",
      sql`${service.kind} <> 'database' OR ${service.source} IS NULL`,
    ),
    index("project_services_by_owner").on(service.projectId, service.createdBy),
    index("project_services_creation_rate").on(
      service.createdBy,
      service.createdAt,
    ),
    check(
      "only_job_services_have_hooks",
      sql`${service.kind} = 'job' OR ${service.hookHardware} IS NULL`,
    ),
    uniqueIndex("project_singleton_service").on(service.projectId, service.kind)
      .where(sql`${service.kind} <> 'job' and (
        ${service.retirement} is null or jsonb_array_length(${service.retirement}->'pending') > 0
      )`),
  ],
);

// Keep the version after revocation so an old form cannot recreate access.
export const ServiceBindings = pgTable(
  "ServiceBindings",
  {
    ownerId: text().notNull(),
    projectId: integer()
      .notNull()
      .references(() => Projects.id),
    environmentId: uuid().notNull(),
    sourceId: uuid()
      .notNull()
      .references(() => ProjectServices.id),
    targetId: uuid()
      .notNull()
      .references(() => ProjectServices.id),
    port: integer().notNull(),
    enabled: boolean().notNull(),
    version: integer().notNull(),
    verifiedAt: timestamp({ withTimezone: true }),
  },
  (binding) => [
    primaryKey({ columns: [binding.sourceId, binding.targetId] }),
    check("distinct_services", sql`${binding.sourceId} <> ${binding.targetId}`),
    check("private_port", sql`${binding.port} in (8080, 5432)`),
    check("binding_version", sql`${binding.version} > 0`),
    index("bindings_by_project").on(binding.projectId),
  ],
);
