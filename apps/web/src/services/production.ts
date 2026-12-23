import "server-only";
import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import { database } from "@repo/database";
import { and, eq, isNull, sql } from "@repo/database/drizzle-orm";
import {
  ProjectServices,
  Projects,
  ResourceStarts as starts,
  type Execution,
} from "@repo/database/schema";
import { catalog } from "./platform-catalog";
import { DefinitionUnavailable } from "./project-definitions";
import {
  healthy,
  productionApps,
  releasesEnabled,
  ReviewChanged,
  rollbackStandby,
  servingApp,
} from "./source-releases";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Start = typeof starts.$inferSelect;
type Service = typeof ProjectServices.$inferSelect;
const limits = catalog.executionDefaults;
export const readinessMs = limits.releaseReadinessTimeoutSeconds * 1000;
export const overlapMs = limits.releaseOverlapMaximumSeconds * 1000;

// Private routing authority. Call for each new connection and recheck during
// forwarding. Only an infrastructure attachment for this exact guest can match.
export const productionTarget = Effect.fn("productionTarget")(function* (
  scope: Pick<Start, "ownerId" | "projectId" | "environmentId" | "serviceId">,
) {
  if (!releasesEnabled) return null;
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const [row] = await tx
          .select({ service: ProjectServices })
          .from(ProjectServices)
          .innerJoin(Projects, eq(Projects.id, ProjectServices.projectId))
          .where(
            and(
              eq(ProjectServices.id, scope.serviceId),
              eq(ProjectServices.createdBy, scope.ownerId),
              isNull(ProjectServices.retirement),
              eq(Projects.id, scope.projectId),
              eq(Projects.userId, scope.ownerId),
              eq(Projects.productionEnvironmentId, scope.environmentId),
              eq(Projects.resourceStatus, "active"),
            ),
          )
          .for("share");
        if (!row) return null;
        const apps = await productionApps(tx, row.service, scope.environmentId);
        const item = servingApp(apps)?.item;
        if (!item?.execution || !item.release?.image || !item.release.port)
          return null;
        return {
          executionId: item.execution.executionId,
          generation: item.execution.generation,
          releaseId: item.release.id,
          image: item.release.image,
          port: item.release.port,
        };
      }),
    catch: () => new DefinitionUnavailable(),
  });
});

async function setProduction(
  tx: Tx,
  item: Start,
  role: NonNullable<Execution["production"]>,
) {
  await tx
    .update(starts)
    .set({
      execution: sql`jsonb_set(${starts.execution},'{production}',to_jsonb(${role}::text))`,
    })
    .where(
      and(
        eq(starts.ownerId, item.ownerId),
        eq(starts.requestId, item.requestId),
        eq(starts.state, "recovery"),
      ),
    );
}

// Locking the project serializes routing with compatibility review. Renew
// the hold even on a return to the very same version. An old acknowledgment
// must not cover traffic that could have reached a different API.
async function holdDependents(tx: Tx, api: Start) {
  if (api.workload !== "backend" || !api.release) return;
  const jobs = await tx
    .select({ job: starts })
    .from(starts)
    .innerJoin(ProjectServices, eq(ProjectServices.id, starts.serviceId))
    .where(
      and(
        eq(starts.ownerId, api.ownerId),
        eq(starts.environmentId, api.environmentId),
        eq(starts.projectId, api.projectId),
        eq(starts.workload, "build"),
        eq(starts.state, "released"),
        eq(ProjectServices.createdBy, api.ownerId),
        isNull(ProjectServices.retirement),
        eq(ProjectServices.projectId, api.projectId),
        eq(ProjectServices.kind, "job"),
        sql`(${starts.release}->'compatibilityHold'->'dependencies'->>${api.serviceId}::text is not null
         or ${starts.release}->'apiDependencies'->>${api.serviceId}::text is not null)`,
      ),
    )
    .for("update");
  for (const { job } of jobs) {
    const version = job.release!;
    const dependencies = {
      ...version.apiDependencies,
      ...version.compatibilityHold?.dependencies,
      [api.serviceId]: api.release.id,
    };
    await tx
      .update(starts)
      .set({
        release: {
          ...version,
          compatibilityHold: { id: randomUUID(), dependencies },
        },
      })
      .where(
        and(
          eq(starts.ownerId, job.ownerId),
          eq(starts.requestId, job.requestId),
        ),
      );
  }
}

export async function rollback(
  tx: Tx,
  item: Start,
  service: Service,
  run: Execution,
  reason: "owner" | "recovery" = "recovery",
) {
  // Neither slot may become routable again after service retirement.
  if (service.retirement || run.production !== "verifying") return;
  const apps = await productionApps(tx, service, item.environmentId);
  const standby = rollbackStandby(apps, item);
  if (standby && healthy(standby)) {
    run.production = "rolledBack";
    await setProduction(tx, item, run.production);
    await setProduction(tx, standby.item, "serving");
    await holdDependents(tx, standby.item);
  } else {
    // The owner asked to restore a version, not to stop the only healthy guest.
    if (reason === "owner") throw new ReviewChanged();
    run.production = "failed";
    if (standby) await setProduction(tx, standby.item, "retiring");
  }
}

// The serving index changes in the same transaction as the matching signed
// observation. A second observation after cutover precedes old-guest cleanup.
export async function observeProduction(
  tx: Tx,
  item: Start,
  service: Service,
  run: Execution,
  now: number,
) {
  if (run.production !== "checking" && run.production !== "verifying") return;
  const apps = await productionApps(tx, service, item.environmentId);
  const previous = apps.find((row) => row.item.requestId !== item.requestId);
  if (run.production === "verifying") {
    if (run.stage !== "ready") {
      await rollback(tx, item, service, run);
      return;
    }
    if (previous) await setProduction(tx, previous.item, "retiring");
    run.production = "serving";
    return;
  }
  if (now >= Math.min(run.readyBy!, run.issuedAt + readinessMs)) {
    run.production = "timedOut";
    return;
  }
  if (run.stage !== "ready") return;
  if (
    previous !== servingApp(apps) ||
    previous?.item.release?.id !==
      (item.release?.resume ? undefined : item.release?.replaces)
  ) {
    run.production = "superseded";
    return;
  }
  if (previous) await setProduction(tx, previous.item, "standby");
  if (!item.release?.resume) await holdDependents(tx, item);
  run.production = previous ? "verifying" : "serving";
}
