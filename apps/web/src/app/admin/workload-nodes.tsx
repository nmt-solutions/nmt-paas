"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useState } from "react";
import { VerifyIdentity } from "@/components/auth/verify-identity";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useTRPC } from "@/trpc/client";
import type { AppRouter } from "@/trpc/routers/_app";

type NodeInfo = inferRouterOutputs<AppRouter>["admin"]["nodes"][number];

const refreshInterval = 2_500;

function gigabytes(bytes: number) {
  return Math.floor(bytes / 1e7) / 100;
}

function NodeRow({ node, stale }: { node: NodeInfo; stale: boolean }) {
  const trpc = useTRPC();
  const client = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const operation = useMutation({
    ...trpc.admin.manageNode.mutationOptions(),
    onSettled: async () => {
      setConfirm(false);
      await client.invalidateQueries(trpc.admin.nodes.queryFilter());
    },
  });
  const selection = operation.variables;
  const { id, name, revision, capacity } = node;
  const pending = selection?.action === "revoke" ? "Revoking…" : "Checking…";
  const unavailable =
    stale && !node.revoked && (node.checking || node.enrolled);
  const status = unavailable ? "Node status is unavailable." : node.status;

  return (
    <div
      role="group"
      aria-label={name}
      className="space-y-3 border-t pt-4 text-sm [overflow-wrap:anywhere]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h3 className="font-semibold">{name}</h3>
          <p role="status">{operation.isPending ? pending : status}</p>
          {capacity && !operation.isPending && !unavailable && (
            <p className="text-muted-foreground">
              Preflight · {capacity.cpuMillicores / 1000} vCPU ·{" "}
              {gigabytes(capacity.memoryBytes)} GB memory ·{" "}
              {gigabytes(capacity.storageBytes)} GB storage
            </p>
          )}
          {!unavailable && node.enrolled && (
            <p>
              {node.reservations === 0
                ? "No reservations"
                : node.reservations === 1
                  ? "1 reservation"
                  : node.reservations + " reservations"}
            </p>
          )}
          <details className="text-muted-foreground">
            <summary className="cursor-pointer text-primary">
              Node details
            </summary>
            <p>{id}</p>
            {node.checkedAt && (
              <p>Last check · {node.checkedAt.toLocaleString()}</p>
            )}
          </details>
        </div>
        {!node.revoked && (
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={operation.isPending || node.checking}
              onClick={() =>
                operation.mutate({
                  id,
                  revision,
                  action: node.enrolled ? "check" : "enroll",
                })
              }
            >
              {node.enrolled ? "Check again" : "Enroll"}
            </Button>
            <Button
              variant="ghost"
              disabled={operation.isPending}
              onClick={() => setConfirm(true)}
            >
              Revoke
            </Button>
          </div>
        )}
      </div>
      {selection && operation.error?.data?.code === "PRECONDITION_REQUIRED" ? (
        <VerifyIdentity
          onCancel={operation.reset}
          onVerified={() => operation.mutate(selection)}
        />
      ) : (
        operation.isError && <p role="alert">Reload and check node status.</p>
      )}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Revoke ${name}?`}
        description="This permanently removes the node’s capacity and blocks further checks. It does not stop workloads."
        confirmLabel="Revoke node"
        pending={operation.isPending}
        onConfirm={() => operation.mutate({ id, revision, action: "revoke" })}
      />
    </div>
  );
}

export function WorkloadNodes() {
  const trpc = useTRPC();
  const nodes = useQuery(
    trpc.admin.nodes.queryOptions(undefined, {
      retry: false,
      // A paused or stalled poll must not keep advertising cached headroom.
      staleTime: 4 * refreshInterval,
      refetchOnMount: "always",
      refetchInterval: (query) =>
        query.state.data?.some(
          (node) => !node.revoked && (node.checking || node.enrolled),
        )
          ? refreshInterval
          : false,
    }),
  );
  if (nodes.error?.data?.code === "FORBIDDEN" || nodes.isPending) return null;
  return (
    <section
      aria-label="Workload nodes"
      className="glass-panel space-y-4 p-5 sm:p-6"
    >
      <h2 className="text-xl font-semibold">Workload nodes</h2>
      {nodes.isError ? (
        <p role="alert">Node status is unavailable.</p>
      ) : (
        nodes.data.length === 0 && (
          <p className="text-sm text-muted-foreground">No approved nodes.</p>
        )
      )}
      {nodes.isSuccess &&
        nodes.data.map((node) => (
          <NodeRow key={node.id} node={node} stale={nodes.isStale} />
        ))}
    </section>
  );
}
