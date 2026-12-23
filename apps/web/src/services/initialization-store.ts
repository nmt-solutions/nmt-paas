import "server-only";
import { isDeepStrictEqual } from "node:util";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import {
  and,
  count,
  eq,
  inArray,
  isNull,
  or,
  sql,
} from "@repo/database/drizzle-orm";
import {
  AppDomains,
  Apps,
  DeploymentDispatches,
  DeploymentLogs,
  DeploymentPublications,
  DomainNames,
  Deployments,
  DisposableTargets as targets,
  EnvVars,
  FrameworkConfig,
  FrontendConfiguration,
  Projects,
  ProjectServices,
  ResourceStarts,
  ServiceBindings,
  ServiceDomains,
  ServiceClientCredentials,
  ServiceSecrets,
  TargetInitializations as operations,
} from "@repo/database/schema";
import { HostReport, HostScope } from "@repo/api-sdk/models/initialization";
import { SecretCustody } from "./secret-custody";

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];

export class InitializationUnavailable extends Schema.TaggedError<InitializationUnavailable>()(
  "InitializationUnavailable",
  {},
) {}

const Approval = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  databaseName: Schema.NonEmptyString,
  clusterId: Schema.NonEmptyString,
  projectId: Schema.Int.check(Schema.isGreaterThan(0)),
  ownerId: Schema.NonEmptyString,
  hostId: Schema.NonEmptyString,
  inventory: Schema.Struct({
    apps: HostScope.fields.apps,
    artifacts: HostScope.fields.artifacts,
  }),
});
type Approval = typeof Approval.Type;

const Report = Schema.Struct({
  approval: Approval,
  host: HostReport,
  retainedProjects: Schema.Int,
  domains: Schema.Array(Schema.String),
  submissions: Schema.Array(Schema.String),
  credentials: Schema.Int,
  logs: Schema.Int,
  publications: Schema.Int,
});
type Report = typeof Report.Type;

function persist<A>(query: () => PromiseLike<A>) {
  return Effect.tryPromise({
    try: query,
    catch: () => new InitializationUnavailable(),
  });
}

function registration(reader: typeof database | Transaction) {
  return reader
    .select({
      approval: targets,
      matchesDatabase: sql<boolean>`
        ${targets.databaseName} = current_database()
        AND ${targets.clusterId} = (SELECT system_identifier::text FROM pg_control_system())
      `,
      report: operations.report,
      operatorId: operations.operatorId,
      startedAt: operations.startedAt,
      completedAt: operations.completedAt,
    })
    .from(targets)
    .leftJoin(operations, eq(operations.targetId, targets.id));
}

function requireMatch(condition: boolean): asserts condition {
  if (!condition) {
    throw new InitializationUnavailable();
  }
}

function decode(row: Awaited<ReturnType<typeof registration>>[number]) {
  const approval = Schema.decodeUnknownSync(Approval)(row.approval);
  const report = row.startedAt
    ? Schema.decodeUnknownSync(Report)(row.report)
    : null;
  if (report) {
    requireMatch(isDeepStrictEqual(report.approval, approval));
  }
  const scope = Schema.decodeUnknownSync(HostScope)({
    targetId: approval.id,
    hostId: approval.hostId,
    ...approval.inventory,
  });
  return { ...row, approval, scope, report };
}

async function readTarget(reader: typeof database | Transaction, id: string) {
  const [row] = await registration(reader).where(eq(targets.id, id));
  if (row?.matchesDatabase !== true) {
    throw new InitializationUnavailable();
  }
  return decode(row);
}

// Share the existing project retirement and worker lifecycle locks. A busy
// worker must finish before its eligibility can be revoked. Never wait for it
// while holding a pool connection that the worker may need.
async function lockScope(tx: Transaction, approval: Approval) {
  const { projectId, ownerId, inventory } = approval;
  const projectLock = await tx.execute(
    sql`SELECT pg_try_advisory_xact_lock(2222, ${projectId}) AS locked`,
  );
  requireMatch(projectLock.rows[0]?.locked === true);
  for (const app of inventory.apps) {
    const appLock = await tx.execute(
      sql`SELECT pg_try_advisory_xact_lock(2121, ${app.id}) AS locked`,
    );
    requireMatch(appLock.rows[0]?.locked === true);
  }
  const [project] = await tx
    .select()
    .from(Projects)
    .where(eq(Projects.id, projectId))
    .for("update");
  requireMatch(project?.userId === ownerId && project.createdBy === ownerId);
  const apps = await tx
    .select()
    .from(Apps)
    .where(eq(Apps.projectId, projectId))
    .orderBy(Apps.id)
    .for("update");
  requireMatch(apps.every((app) => app.createdBy === ownerId));
  const appIds = apps.map((app) => app.id);
  const deployments = await tx
    .select({
      id: Deployments.id,
      appId: Deployments.appId,
      userId: Deployments.userId,
      createdBy: Deployments.createdBy,
    })
    .from(Deployments)
    .where(inArray(Deployments.appId, appIds))
    .orderBy(Deployments.id)
    .for("update");
  requireMatch(
    deployments.every(
      (item) => item.userId === ownerId && item.createdBy === ownerId,
    ),
  );
  const membership = apps.map((app) => ({
    id: app.id,
    deployments: deployments
      .filter((item) => item.appId === app.id)
      .map((item) => item.id),
  }));
  requireMatch(isDeepStrictEqual(membership, inventory.apps));
  return {
    appIds,
    deploymentIds: deployments.map((item) => item.id),
    environmentId: project.productionEnvironmentId,
  };
}

// Deleting the dispatch, worker lookup and encrypted bindings in the same
// commit as the cleanup intent fences old messages even after a process crash.
// Any foreign dependent aborts the entire transaction before host mutation.
async function fence(
  tx: Transaction,
  approval: Approval,
  host: HostReport,
  custody: SecretCustody["Service"],
) {
  const { projectId, ownerId } = approval;
  const { appIds, deploymentIds, environmentId } = await lockScope(
    tx,
    approval,
  );
  const dispatches = await tx
    .delete(DeploymentDispatches)
    .where(inArray(DeploymentDispatches.deploymentId, deploymentIds))
    .returning({
      owner: DeploymentDispatches.userId,
      id: DeploymentDispatches.submissionId,
    });
  requireMatch(dispatches.every((item) => item.owner === ownerId));
  const publications = await tx
    .delete(DeploymentPublications)
    .where(inArray(DeploymentPublications.deploymentId, deploymentIds));
  const logs = await tx
    .delete(DeploymentLogs)
    .where(inArray(DeploymentLogs.deploymentId, deploymentIds));
  await tx.delete(Deployments).where(inArray(Deployments.id, deploymentIds));
  const domains = await tx
    .delete(AppDomains)
    .where(inArray(AppDomains.appId, appIds))
    .returning({
      name: AppDomains.domain,
      owner: AppDomains.userId,
      creator: AppDomains.createdBy,
    });
  requireMatch(
    domains.every((item) => item.owner === ownerId && item.creator === ownerId),
  );
  const frameworks = await tx
    .delete(FrameworkConfig)
    .where(inArray(FrameworkConfig.appId, appIds))
    .returning({ creator: FrameworkConfig.createdBy });
  requireMatch(frameworks.every((item) => item.creator === ownerId));
  // Both foreign keys cascade. Check every binding before deleting either parent.
  const clients = await tx
    .delete(ServiceClientCredentials)
    .where(
      or(
        eq(ServiceClientCredentials.projectId, projectId),
        inArray(ServiceClientCredentials.serviceId, appIds),
      ),
    )
    .returning({
      owner: ServiceClientCredentials.ownerId,
      projectId: ServiceClientCredentials.projectId,
      serviceId: ServiceClientCredentials.serviceId,
    });
  requireMatch(
    clients.every(
      (client) =>
        client.owner === ownerId &&
        client.projectId === projectId &&
        appIds.includes(client.serviceId),
    ),
  );
  await tx.delete(Apps).where(inArray(Apps.id, appIds));
  const secrets = await tx
    .delete(EnvVars)
    .where(eq(EnvVars.projectId, projectId))
    .returning({ creator: EnvVars.createdBy });
  requireMatch(secrets.every((item) => item.creator === ownerId));
  // Each secret owns its versions. Check both parents before committing
  // their removal and keep the independent access audit intact.
  const scoped = await tx
    .delete(ServiceSecrets)
    .where(eq(ServiceSecrets.projectId, projectId))
    .returning({
      id: ServiceSecrets.id,
      version: ServiceSecrets.version,
      owner: ServiceSecrets.ownerId,
      serviceId: ServiceSecrets.serviceId,
      environmentId: ServiceSecrets.environmentId,
    });
  const configuration = await tx
    .delete(FrontendConfiguration)
    .where(eq(FrontendConfiguration.projectId, projectId))
    .returning({
      owner: FrontendConfiguration.ownerId,
      serviceId: FrontendConfiguration.serviceId,
      environmentId: FrontendConfiguration.environmentId,
    });
  const requests = await tx
    .delete(ResourceStarts)
    .where(eq(ResourceStarts.projectId, projectId))
    .returning({
      owner: ResourceStarts.ownerId,
      serviceId: ResourceStarts.serviceId,
      environmentId: ResourceStarts.environmentId,
      state: ResourceStarts.state,
      retainedVolume: sql<boolean>`${ResourceStarts.execution}->>'retainedVolumeId' is not null`,
    });
  const bindings = await tx
    .delete(ServiceBindings)
    .where(eq(ServiceBindings.projectId, projectId))
    .returning({
      owner: ServiceBindings.ownerId,
      environmentId: ServiceBindings.environmentId,
      sourceId: ServiceBindings.sourceId,
      targetId: ServiceBindings.targetId,
    });
  const assigned = await tx
    .select({ name: DomainNames.domain, requested: ServiceDomains.domain })
    .from(DomainNames)
    .innerJoin(
      ServiceDomains,
      eq(DomainNames.serviceDomainId, ServiceDomains.id),
    )
    .where(eq(ServiceDomains.projectId, projectId));
  requireMatch(assigned.every((item) => item.name === item.requested));
  const claims = await tx
    .delete(ServiceDomains)
    .where(eq(ServiceDomains.projectId, projectId))
    .returning();
  const definitions = await tx
    .delete(ProjectServices)
    .where(eq(ProjectServices.projectId, projectId))
    .returning({ id: ProjectServices.id, creator: ProjectServices.createdBy });
  requireMatch(definitions.every((item) => item.creator === ownerId));
  const ids = new Set(definitions.map((item) => item.id));
  requireMatch(
    claims.every(
      (item) =>
        item.ownerId === ownerId &&
        item.environmentId === environmentId &&
        ids.has(item.serviceId),
    ),
  );
  requireMatch(
    bindings.every(
      (binding) =>
        binding.owner === ownerId &&
        binding.environmentId === environmentId &&
        ids.has(binding.sourceId) &&
        ids.has(binding.targetId),
    ),
  );
  // Initialization cannot prove execution stopped. Roll back the entire
  // cleanup if any hold is uncertain or has crossed an ownership boundary.
  requireMatch(
    requests.every(
      (item) =>
        item.owner === ownerId &&
        item.environmentId === environmentId &&
        ids.has(item.serviceId) &&
        !item.retainedVolume &&
        item.state !== "recovery",
    ),
  );
  requireMatch(
    [...scoped, ...configuration].every(
      (secret) =>
        secret.owner === ownerId &&
        secret.environmentId === environmentId &&
        ids.has(secret.serviceId),
    ),
  );
  await tx.delete(Projects).where(eq(Projects.id, projectId));
  const [retained] = await tx.select({ total: count() }).from(Projects);
  // An empty inventory can also come from a stale restore. Check it against
  // independent custody after validating every dependent owner.
  await custody.retireCopies(approval, environmentId, scoped);
  return {
    approval,
    host,
    retainedProjects: retained!.total,
    // Pending proof requests never reserved their names.
    domains: [...domains, ...assigned].map((item) => item.name),
    submissions: dispatches.map((item) => item.id),
    credentials: secrets.length + clients.length + scoped.length,
    logs: logs.rowCount ?? 0,
    publications: publications.rowCount ?? 0,
  } satisfies Report;
}

const store = {
  list: () =>
    persist(async () =>
      (await registration(database).orderBy(targets.projectId)).map(decode),
    ),
  read: (id: string) => persist(() => readTarget(database, id)),
  start: Effect.fnUntraced(function* (
    approval: Approval,
    operatorId: string,
    host: HostReport,
  ) {
    const custody = yield* SecretCustody;
    return yield* persist(() =>
      database.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '3s'`);
        // Serialize duplicate starts without requiring UPDATE grants on the
        // independently managed registry.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(2223, ${approval.projectId})`,
        );
        const current = await readTarget(tx, approval.id);
        requireMatch(isDeepStrictEqual(approval, current.approval));
        if (current.report) {
          return current;
        }
        const report = await fence(tx, approval, host, custody);
        await tx
          .insert(operations)
          .values({ targetId: approval.id, operatorId, report });
        return readTarget(tx, approval.id);
      }),
    );
  }, Effect.provide(SecretCustody.layer)),
  finish: (report: Report, host: HostReport) =>
    persist(() =>
      database
        .update(operations)
        .set({
          report: { ...report, host },
          completedAt: host.remaining.length === 0 ? sql`now()` : null,
        })
        .where(
          and(
            eq(operations.targetId, report.approval.id),
            isNull(operations.completedAt),
          ),
        ),
    ),
};

export class TargetStore extends Context.Service<TargetStore, typeof store>()(
  "web/TargetStore",
) {
  static readonly layer = Layer.succeed(TargetStore, store);
}
