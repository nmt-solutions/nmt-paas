import "server-only";
import * as Effect from "effect/Effect";
import { verifyTarget, HostUnconfirmed } from "@repo/api-sdk/initialization";
import { approvalLabel } from "@repo/api-sdk/models/initialization";
import {
  TargetStore,
  type InitializationUnavailable,
} from "./initialization-store";

export const listTargets = Effect.fn("listTargets")(function* () {
  const store = yield* TargetStore;
  const targets = yield* store.list();
  return targets.map(
    ({
      approval,
      scope,
      report,
      operatorId,
      startedAt,
      completedAt,
      matchesDatabase,
    }) => ({
      ...scope,
      matchesDatabase,
      label: approvalLabel(scope),
      projectId: approval.projectId,
      databaseName: approval.databaseName,
      operatorId,
      startedAt,
      completedAt,
      report: report && {
        retainedProjects: report.retainedProjects,
        retainedContainers: report.host.retainedContainers,
        retainedVolumes: report.host.retainedVolumes,
        remaining: report.host.remaining,
        credentials: report.credentials,
        logs: report.logs,
        publications: report.publications,
        submissions: report.submissions.length,
      },
    }),
  );
});

export const initialize = Effect.fn("initialize")(function* (
  id: string,
  operatorId: string,
) {
  const store = yield* TargetStore;
  let target = yield* store.read(id);
  if (!target.report) {
    const host = yield* verifyTarget("inspect", target.scope);
    target = yield* store.start(target.approval, operatorId, host);
  }
  if (!target.report || target.completedAt) {
    return;
  }

  // Loss of an acknowledgement leaves an actionable, durable record. The
  // next operator request reconciles the same IDs even after a restart.
  const host = yield* verifyTarget("remove", target.scope).pipe(
    Effect.catchTag("HostUnconfirmed", () => Effect.succeed(null)),
  );
  if (host) {
    yield* store.finish(target.report, host);
  }
});

export type InitializationError = HostUnconfirmed | InitializationUnavailable;
