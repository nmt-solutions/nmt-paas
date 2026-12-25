import "server-only";
import * as Effect from "effect/Effect";
import { database } from "@repo/database";
import { withAppLifecycleLock } from "@repo/database/access-layer/app-retirement.dal";
import { activeDeploymentScope } from "@repo/database/access-layer/app-eligibility";
import { and, desc, eq, sql } from "@repo/database/drizzle-orm";
import {
  Apps,
  Deployments,
  Projects,
  SecurityAudit,
  NodeOperations as operations,
} from "@repo/database/schema";
import { operateRuntime } from "@repo/api-sdk/node-operation";
import type { RuntimeSelection } from "@repo/api-sdk/models/node-operation";
import { InitializationUnavailable, TargetStore } from "./initialization-store";

function persist<A>(query: () => PromiseLike<A>) {
  return Effect.tryPromise({
    try: query,
    catch: () => new InitializationUnavailable(),
  });
}

// An approval authorizes cleanup separately. Only the actual owner may
// operate a current test runtime and only while that project is still active.
export const listRuntimes = Effect.fn("listRuntimes")(function* (
  ownerId: string,
) {
  const store = yield* TargetStore;
  const targets = yield* store.list();
  const runtimes = [];
  for (const { scope, approval, report, matchesDatabase } of targets) {
    if (!matchesDatabase || report || approval.ownerId !== ownerId) continue;
    for (const item of scope.artifacts) {
      if (item.kind !== "runtime") continue;
      const app = scope.apps.find((a) =>
        a.deployments.includes(item.deploymentId),
      );
      if (!app) continue;
      const [deployment] = yield* persist(() =>
        database
          .select({ id: Deployments.id })
          .from(Deployments)
          .innerJoin(Apps, eq(Apps.id, Deployments.appId))
          .innerJoin(Projects, eq(Projects.id, Apps.projectId))
          .where(
            and(
              activeDeploymentScope(ownerId),
              eq(Projects.createdBy, ownerId),
              eq(Projects.id, approval.projectId),
              eq(Apps.id, app.id),
              eq(Deployments.id, item.deploymentId),
              eq(Deployments.env, "production"),
              eq(Deployments.status, "success"),
              eq(Deployments.executionComplete, true),
              eq(Deployments.generation, Apps.desiredGeneration),
            ),
          ),
      );
      if (!deployment) continue;
      const [last] = yield* persist(() =>
        database
          .select()
          .from(operations)
          .where(
            and(
              eq(operations.targetId, scope.targetId),
              eq(operations.runtimeId, item.id),
              eq(operations.operatorId, ownerId),
            ),
          )
          .orderBy(desc(operations.revision))
          .limit(1),
      );
      runtimes.push({
        targetId: scope.targetId,
        hostId: scope.hostId,
        appId: app.id,
        deploymentId: deployment.id,
        runtimeId: item.id,
        last: last ?? null,
      });
    }
  }
  return runtimes;
});

const findRuntime = Effect.fnUntraced(function* (
  selection: RuntimeSelection,
  ownerId: string,
) {
  const items = yield* listRuntimes(ownerId);
  const item = items.find(
    (r) =>
      r.targetId === selection.targetId && r.runtimeId === selection.runtimeId,
  );
  if (!item || (item.last?.id ?? null) !== selection.previous)
    return yield* new InitializationUnavailable();
  return item;
});

const applyOperation = Effect.fn("applyOperation")(function* (
  selection: RuntimeSelection,
  ownerId: string,
  lockedAppId: number,
) {
  const { last, ...scope } = yield* findRuntime(selection, ownerId);
  if (scope.appId !== lockedAppId)
    return yield* new InitializationUnavailable();
  const action = selection.action;
  if (
    (action === "start" && last?.state !== "stopped") ||
    (action === "stop" && last?.state !== "running")
  )
    return yield* new InitializationUnavailable();
  const audit = {
    principalId: ownerId,
    category: "command",
    targetId: scope.targetId,
    appId: lockedAppId,
    revision: (last?.revision ?? 0) + 1,
  };
  const requestLabels = {
    inspect: "Runtime inspection requested",
    start: "Runtime start requested",
    stop: "Runtime stop requested",
  };
  const intent = yield* persist(() =>
    database.transaction(async (tx) => {
      const [created] = await tx
        .insert(operations)
        .values({
          targetId: scope.targetId,
          runtimeId: scope.runtimeId,
          operatorId: ownerId,
          revision: audit.revision,
          action,
        })
        .onConflictDoNothing()
        .returning();
      if (!created) throw new InitializationUnavailable();
      await tx.insert(SecurityAudit).values({
        ...audit,
        subjectId: created.id,
        actor: "Operator",
        action: requestLabels[action],
      });
      return created;
    }),
  );
  const state = yield* operateRuntime({
    ...scope,
    ownerId,
    action,
    operationId: intent.id,
  });
  const receipts = {
    unknown: "Runtime result unconfirmed",
    denied: "Runtime command denied",
    running: "Runtime running",
    stopped: "Runtime stopped",
  };
  yield* persist(() =>
    database.transaction(async (tx) => {
      const [recorded] = await tx
        .update(operations)
        .set({ state, finishedAt: sql`now()` })
        .where(eq(operations.id, intent.id))
        .returning({ id: operations.id });
      if (!recorded) throw new InitializationUnavailable();
      await tx.insert(SecurityAudit).values({
        ...audit,
        subjectId: intent.id,
        actor: "Runtime controller",
        action: receipts[state],
      });
    }),
  );
});

export const controlRuntime = Effect.fn("controlRuntime")(function* (
  selection: RuntimeSelection,
  ownerId: string,
) {
  const store = yield* TargetStore;
  const { appId } = yield* findRuntime(selection, ownerId);

  // Re-read authority after waiting. The same session lock serializes
  // retirement without keeping a database transaction open during node I/O.
  const operation = applyOperation(selection, ownerId, appId).pipe(
    Effect.provideService(TargetStore, store),
  );
  yield* Effect.tryPromise({
    try: (signal) =>
      withAppLifecycleLock(appId, () =>
        Effect.runPromise(operation, { signal }),
      ),
    catch: () => new InitializationUnavailable(),
  });
});
