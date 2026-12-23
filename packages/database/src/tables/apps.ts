import { index, pgTable, serial, text, jsonb } from "drizzle-orm/pg-core";
import { timestampDefault, ResourceStatus } from "../common";
import { GitProvider, AppEnv } from "../enums";
import { bigint, integer } from "drizzle-orm/pg-core";
import { Projects } from "./project";

export const Apps = pgTable(
  "Apps",
  {
    id: serial("id").primaryKey(),
    appName: text("appName").notNull(),
    projectId: bigint({ mode: "number" })
      .notNull()
      .references(() => Projects.id),
    gitProvider: GitProvider("gitProvider").notNull(),
    repoId: bigint({ mode: "number" }).notNull(),
    // The production generation whose container the owner wants started.
    desiredGeneration: integer().notNull().default(0),
    retirement: jsonb("retirement").$type<{
      status: "pending" | "complete";
      message: string;
    }>(),
    resourceStatus: ResourceStatus(),
    createdAt: timestampDefault("createdAt"),
    createdBy: text("createdBy").notNull(),
    modifiedAt: timestampDefault("modifiedAt", { frequent: true }),
    modifiedBy: text("modifiedBy"),
  },
  (app) => [index("apps_creation_rate").on(app.createdBy, app.createdAt)],
);

export const AppDomains = pgTable("AppDomains", {
  id: serial("id").primaryKey(),
  appId: bigint({ mode: "number" })
    .notNull()
    .references(() => Apps.id),
  domain: text("domain").notNull().unique("unique_app_domain"),
  env: AppEnv("env").notNull(),
  userId: text("userId").notNull(),
  resourceStatus: ResourceStatus(),
  createdAt: timestampDefault("createdAt"),
  createdBy: text("createdBy").notNull(),
  modifiedAt: timestampDefault("modifiedAt", { frequent: true }),
  modifiedBy: text("modifiedBy"),
});
