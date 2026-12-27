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
  const [confirm, setConfirm] = useState<"drain" | "revoke" | null>(null);
  const operation = useMutation({
    ...trpc.admin.manageNode.mutationOptions(),
    onSettled: async () => {
      setConfirm(null);
      await client.invalidateQueries(trpc.admin.nodes.queryFilter());
    },
  });
  const selection = operation.variables;
  const { id, name, revision, capacity } = node;
  const pending = selection?.action === "revoke" ? "Revoking…" : "Updating…";
  const unavailable =
    stale &&
    !node.revoked &&
    (node.checking || node.enrolled || node.quarantined);
  const status = unavailable ? "Node status is unavailable." : node.status;

  return (
    <div
      id={`node-${id}`}
      role="group"
      aria-label={name}
      className="space-y-3 border-t pt-4 text-sm [overflow-wrap:anywhere]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h3 className="font-semibold">{name}</h3>
          <p role="status">{operation.isPending ? pending : status}</p>
          {node.quarantined && !node.revoked && (
            <p className="text-muted-foreground">
              Verify the host, guests and disks before clearing quarantine.
            </p>
          )}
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
            {!unavailable && <p>Revision {revision}</p>}
            {node.checkedAt && (
              <p>Last check · {node.checkedAt.toLocaleString()}</p>
            )}
          </details>
        </div>
        {!node.revoked && !node.retiring && !node.quarantined && (
          <div className="flex flex-wrap gap-2">
            {!node.draining && (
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
            )}
            {node.enrolled && !node.draining && (
              <Button
                variant="outline"
                disabled={operation.isPending || unavailable}
                onClick={() => setConfirm("drain")}
              >
                Drain
              </Button>
            )}
            {node.draining && !node.reservations && !unavailable && (
              <Button
                variant="outline"
                disabled={operation.isPending}
                onClick={() =>
                  operation.mutate({ id, revision, action: "resume" })
                }
              >
                Resume
              </Button>
            )}
            {node.canRevoke && (
              <Button
                variant="ghost"
                disabled={operation.isPending}
                onClick={() => setConfirm("revoke")}
              >
                Revoke
              </Button>
            )}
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
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
        title={confirm === "drain" ? `Drain ${name}?` : `Revoke ${name}?`}
        description={
          confirm === "drain"
            ? "Block new work and request a stop for each workload. Data stays on this node. Hardware stays reserved until each stop is confirmed."
            : "Permanently revoke this node’s access. Running work may continue, and its hardware will stay reserved."
        }
        confirmLabel={confirm === "drain" ? "Drain node" : "Revoke node"}
        pending={operation.isPending}
        onConfirm={() => {
          if (confirm) operation.mutate({ id, revision, action: confirm });
        }}
      />
    </div>
  );
}

export function useWorkloadNodes() {
  const trpc = useTRPC();
  return useQuery(
    trpc.admin.nodes.queryOptions(undefined, {
      retry: false,
      // A paused or stalled poll must not keep advertising cached headroom.
      staleTime: 4 * refreshInterval,
      refetchOnMount: "always",
      refetchInterval: refreshInterval,
    }),
  );
}

export type NodeInventory = ReturnType<typeof useWorkloadNodes>;

export function WorkloadNodes({ nodes }: { nodes: NodeInventory }) {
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
