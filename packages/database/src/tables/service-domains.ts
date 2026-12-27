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
import { AppDomains } from "./apps";
import { Projects, ProjectServices } from "./project";

// A challenge is specific to one name and production service. It grants no
// exclusive rights, so an unverified request cannot squat on another name.
export const ServiceDomains = pgTable(
  "ServiceDomains",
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
    domain: text().notNull(),
    attempt: uuid(),
    failure: text({ enum: ["record", "conflict"] }),
  },
  (table) => [
    unique("service_domain_request").on(table.serviceId, table.domain),
    index("domains_by_project").on(table.projectId),
  ],
);

// Both imported apps and verified service domains use this single unique
// namespace. Pending proof requests never enter it.
export const DomainNames = pgTable(
  "DomainNames",
  {
    domain: text().primaryKey(),
    appDomainId: integer()
      .unique()
      .references(() => AppDomains.id, { onDelete: "cascade" }),
    serviceDomainId: uuid()
      .unique()
      .references(() => ServiceDomains.id, { onDelete: "cascade" }),
    verifiedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    check(
      "domain_assignment",
      sql`num_nonnulls(${table.appDomainId}, ${table.serviceDomainId}) = 1 and (${table.verifiedAt} is null) = (${table.serviceDomainId} is null)`,
    ),
    check(
      "canonical_domain",
      sql`${table.domain} = lower(rtrim(${table.domain}, '.'))`,
    ),
  ],
);
