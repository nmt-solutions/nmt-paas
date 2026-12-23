"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useState } from "react";
import { useTRPC } from "@/trpc/client";
import type { AppRouter } from "@/trpc/routers/_app";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { VerifyIdentity } from "@/components/auth/verify-identity";

type Target = inferRouterOutputs<AppRouter>["admin"]["targets"][number];

function quantity(count: number, label: string) {
  return `${count} ${label}${count === 1 ? "" : "s"}`;
}

function TargetRow({ target }: { target: Target }) {
  const trpc = useTRPC();
  const client = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const action = useMutation({
    ...trpc.admin.initialize.mutationOptions(),
    onSettled: async (_, error) => {
      setConfirm(false);
      if (error?.data?.code === "PRECONDITION_REQUIRED") return;
      await Promise.all([
        client.invalidateQueries(trpc.admin.targets.queryFilter()),
        client.invalidateQueries(trpc.admin.runtimes.queryFilter()),
        client.invalidateQueries(trpc.project.pathFilter()),
        client.invalidateQueries(trpc.app.pathFilter()),
      ]);
    },
  });
  const { report, completedAt, projectId } = target;
  const label = `Project #${projectId}`;

  if (!target.matchesDatabase) {
    return (
      <section aria-label={label} className="space-y-1 border-t pt-4 text-sm">
        <h3 className="font-semibold">{label}</h3>
        <p>Database identity mismatch</p>
      </section>
    );
  }

  return (
    <section
      aria-label={label}
      className="space-y-3 border-t pt-4 text-sm [overflow-wrap:anywhere]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h3 className="font-semibold">
            {label} · {target.databaseName}
          </h3>
          <p className="text-muted-foreground">Host {target.hostId}</p>
        </div>
        {!completedAt && (
          <Button
            variant="outline"
            disabled={action.isPending}
            onClick={() => {
              if (report) {
                action.mutate({ targetId: target.targetId });
              } else {
                setConfirm(true);
              }
            }}
          >
            {report ? "Retry cleanup" : "Initialize"}
          </Button>
        )}
      </div>
      <p role="status" className="font-medium text-foreground">
        {completedAt
          ? "Initialization complete"
          : report
            ? "Recovery required"
            : "Registered for initialization"}
      </p>
      {action.error?.data?.code === "PRECONDITION_REQUIRED" ? (
        <VerifyIdentity
          onCancel={action.reset}
          onVerified={() => action.mutate({ targetId: target.targetId })}
        />
      ) : (
        action.isError && (
          <p role="alert">
            Could not verify the result. Check the target and reload.
          </p>
        )
      )}
      {report && !completedAt && (
        <p>
          {report.remaining.length > 0
            ? quantity(report.remaining.length, "artifact") + " unconfirmed."
            : "Host confirmation pending."}{" "}
          Check the host and retry cleanup.
        </p>
      )}
      {report && completedAt && (
        <p>
          Retained {quantity(report.retainedProjects, "project")},{" "}
          {quantity(report.retainedContainers, "container")} and{" "}
          {quantity(report.retainedVolumes, "volume")}.
        </p>
      )}
      <details>
        <summary className="cursor-pointer text-primary">
          Target details
        </summary>
        <div className="mt-2 space-y-1 rounded-md bg-muted p-3 font-mono text-xs">
          <p>Target {target.targetId}</p>
          {!report && <p>Required daemon label {target.label}</p>}
          {target.apps.map((app) => (
            <p key={app.id}>
              App #{app.id} · Deployments {app.deployments.join(", ") || "none"}
            </p>
          ))}
          {target.artifacts.map((item) => (
            <p key={item.id}>
              {item.kind} {item.id}{" "}
              {report?.remaining.includes(item.id) && "· unconfirmed"}
            </p>
          ))}
          {report && (
            <p>
              Removed {quantity(report.credentials, "credential")},{" "}
              {report.submissions} dispatch records,{" "}
              {quantity(report.logs, "log")} and{" "}
              {quantity(report.publications, "publication")}.
            </p>
          )}
          {target.startedAt && (
            <p>
              Started by {target.operatorId} · {target.startedAt.toISOString()}
            </p>
          )}
          {completedAt && <p>Completed {completedAt.toISOString()}</p>}
        </div>
      </details>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Initialize ${label}?`}
        description={`Permanently remove this project's data, credentials and listed artifacts on ${target.hostId}. This cannot be undone.`}
        confirmLabel="Remove test data"
        pending={action.isPending}
        onConfirm={() => action.mutate({ targetId: target.targetId })}
      />
    </section>
  );
}

export function DisposableTargets() {
  const trpc = useTRPC();
  const targets = useQuery(
    trpc.admin.targets.queryOptions(undefined, {
      retry: false,
      staleTime: 0,
    }),
  );
  if (targets.error?.data?.code === "FORBIDDEN") {
    return <p role="alert">Operator access required.</p>;
  }
  return (
    <section className="glass-panel space-y-4 p-5 sm:p-6">
      <h2 className="text-xl font-semibold">Disposable targets</h2>
      {targets.isPending && <p>Checking targets…</p>}
      {targets.isError && <p role="alert">Target status is unavailable.</p>}
      {targets.data?.length === 0 && <p>No disposable targets registered.</p>}
      {targets.isSuccess &&
        targets.data.map((target) => (
          <TargetRow key={target.targetId} target={target} />
        ))}
    </section>
  );
}
