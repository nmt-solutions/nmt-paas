"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@/trpc/routers/_app";
import { VerifyIdentity } from "@/components/auth/verify-identity";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useTRPC } from "@/trpc/client";

type Pool = inferRouterOutputs<AppRouter>["admin"]["provisioningPools"][number];

function rupees(paise: number) {
  return (
    "₹" +
    (paise / 100).toLocaleString("en-IN", {
      minimumFractionDigits: paise % 100 ? 2 : 0,
    })
  );
}

function planningStatus(pool: Pool) {
  if (!pool.enabled) return;
  if (pool.heldNodes >= pool.maxNodes) return "Node limit reached";
  if (pool.costPaise > 0 && !pool.costApproved)
    return "Approve the machine cost to plan new capacity.";
  if (pool.heldPaise + pool.costPaise > pool.budgetPaise)
    return "Budget too low for another machine.";
  if (!pool.available) return "No eligible machines.";
}

type Host = Pool["existingHosts"][number];

function hostStatus(host: Host) {
  const progress = host.retirement;
  if (progress) {
    if (progress.stage === "released") return "Released";
    if (progress.checking) return "Checking retirement…";
    if (progress.problem === "disk") return "Quarantined · Disk check failed";
    if (progress.stage === "releasing") return "Release unconfirmed";
    if (progress.problem === "reservations") return "Verify outstanding stops";
    if (progress.problem === "data") return "Retained data · Review required";
    if (progress.problem === "evidence")
      return "Check machine and fencing evidence";
    if (progress.problem === "identity") return "Identity removal unconfirmed";
    if (progress.stage === "revoked") return "Quarantined · Identity revoked";
    return "Waiting for fencing";
  }
  if (host.revoked) return "Revoked";
  if (host.draining) return "Drain requested";
  if (host.state === "cleaned")
    return "Identity removed · Slot held for review";
  if (host.state === "enrolled") return "Enrolled";
  if (host.checking)
    return host.cleanupRequested ? "Cleaning up…" : "Checking host…";
  if (host.cleanupRequested) return "Cleanup unconfirmed";
  if (host.preflightFailed) return "Preflight failed · No capacity added";
  if (host.maas) {
    if (host.maasBlocked) return "Check inventory and access";
    if (!host.eligible) return "On hold · Review required";
    if (host.maasStage === "allocating") return "Allocation unconfirmed";
    if (host.maasStage === "deploying") return "Deployment unconfirmed";
    if (host.maasStage === "installing") return "Deployment in progress";
    if (host.maasStage === "deployed") return "Enrollment unconfirmed";
    return "Ready to provision with MAAS";
  }
  if (host.state === "uncertain") return "Outcome unknown";
  return host.eligible ? "Ready to add" : "Unavailable";
}

function Retirement({ host, pool }: { host: Host; pool: Pool }) {
  const trpc = useTRPC();
  const client = useQueryClient();
  const [confirm, setConfirm] = useState<number>();
  const operation = useMutation({
    ...trpc.admin.retireWorker.mutationOptions(),
    onSettled: async () => {
      setConfirm(undefined);
      await Promise.all([
        client.invalidateQueries(trpc.admin.provisioningPools.queryFilter()),
        client.invalidateQueries(trpc.admin.nodes.queryFilter()),
      ]);
    },
  });
  const selection = operation.variables;
  const nodeRevision = host.nodeRevision;
  if (host.retirement?.stage === "released")
    return (
      <details className="text-muted-foreground">
        <summary className="cursor-pointer text-primary">
          Retirement evidence
        </summary>
        <p>Fence verified · Identity revoked</p>
        <p>Node {host.nodeId}</p>
        <p>
          {host.retirement.verifiedBytes?.toLocaleString("en-IN")} bytes
          verified
        </p>
        <p>
          Released {host.retirement.releasedAt?.toLocaleString()} · Cost
          retained
        </p>
      </details>
    );
  if (!host.canRetire || nodeRevision === null) return null;
  const progress = host.retirement;
  const release = progress?.stage === "revoked";
  const reconcile = progress?.stage === "releasing";
  return (
    <div className="space-y-2">
      {progress ? (
        <Button
          variant="outline"
          size="sm"
          disabled={operation.isPending || !!progress.checking}
          onClick={() =>
            operation.mutate({
              id: host.id,
              revision: pool.revision,
              nodeRevision,
              attempt: progress.attempt,
              action: release ? "release" : reconcile ? "reconcile" : "check",
            })
          }
        >
          {release
            ? "Verify and release"
            : reconcile
              ? "Check release"
              : "Check retirement"}
        </Button>
      ) : (
        <Button
          variant="outline"
          size="sm"
          disabled={operation.isPending}
          onClick={() => setConfirm(nodeRevision)}
        >
          Retire {host.name}
        </Button>
      )}
      <ConfirmDialog
        open={confirm === nodeRevision}
        onOpenChange={(open) => {
          if (!open) setConfirm(undefined);
        }}
        title={`Retire ${host.name}?`}
        description={`Stop work and permanently block starts on node ${host.nodeId}. Release requires verified fencing, identity removal and disk sanitization.`}
        confirmLabel="Drain and retire"
        pending={operation.isPending}
        onConfirm={() =>
          operation.mutate({
            id: host.id,
            revision: pool.revision,
            nodeRevision,
            attempt: 0,
            action: "retire",
          })
        }
      />
      {selection && operation.error?.data?.code === "PRECONDITION_REQUIRED" ? (
        <VerifyIdentity
          onCancel={operation.reset}
          onVerified={() => operation.mutate(selection)}
        />
      ) : (
        operation.isError && (
          <p role="alert">
            Reload and check retirement approval and retained data.
          </p>
        )
      )}
    </div>
  );
}

function ExistingHost({ pool, host }: { pool: Pool; host: Host }) {
  const trpc = useTRPC();
  const client = useQueryClient();
  const [confirm, setConfirm] = useState<number>();
  const operation = useMutation({
    ...trpc.admin.manageExistingHost.mutationOptions(),
    onSettled: async () => {
      setConfirm(undefined);
      await Promise.all([
        client.invalidateQueries(trpc.admin.provisioningPools.queryFilter()),
        client.invalidateQueries(trpc.admin.nodes.queryFilter()),
      ]);
    },
  });
  const selection = operation.variables;
  const submit = (
    action: "add" | "reconcile" | "cleanup" | "provision" | "check-maas",
  ) =>
    operation.mutate({
      id: host.id,
      revision: pool.revision,
      attempt: host.attempt,
      action,
    });
  const canEnroll =
    host.eligible &&
    pool.enabled &&
    (pool.costPaise === 0 || pool.costApproved);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status">
          {host.name} · {hostStatus(host)}
        </p>
        {!host.checking && (
          <div className="flex flex-wrap gap-2">
            {host.state === "pending" && canEnroll && (
              <Button
                size="sm"
                disabled={operation.isPending}
                onClick={() => submit(host.maas ? "provision" : "add")}
              >
                {host.maas ? "Provision" : "Add"} {host.name}
              </Button>
            )}
            {host.state === "uncertain" && host.maas && canEnroll && (
              <Button
                size="sm"
                disabled={operation.isPending}
                onClick={() => submit("check-maas")}
              >
                Check MAAS and continue
              </Button>
            )}
            {host.state === "uncertain" && !host.maas && (
              <>
                {canEnroll && !host.cleanupRequested && (
                  <Button
                    size="sm"
                    disabled={operation.isPending}
                    onClick={() => submit("reconcile")}
                  >
                    Check outcome
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={operation.isPending}
                  onClick={() => {
                    if (host.cleanupRequested) submit("cleanup");
                    else setConfirm(host.attempt);
                  }}
                >
                  {host.cleanupRequested ? "Check cleanup" : "Clean up"}
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      <Retirement host={host} pool={pool} />
      {selection && operation.error?.data?.code === "PRECONDITION_REQUIRED" ? (
        <VerifyIdentity
          onCancel={operation.reset}
          onVerified={() => operation.mutate(selection)}
        />
      ) : (
        operation.isError && <p role="alert">Reload and check host approval.</p>
      )}
      <ConfirmDialog
        open={confirm === host.attempt && host.state === "uncertain"}
        onOpenChange={(open) => {
          if (!open) setConfirm(undefined);
        }}
        title={`Clean up ${host.name}?`}
        description="Remove the temporary identity and block enrollment. The slot and any cost stay held for review."
        confirmLabel="Remove identity"
        pending={operation.isPending}
        onConfirm={() => submit("cleanup")}
      />
    </div>
  );
}

function PoolSettings({ pool }: { pool: Pool }) {
  const trpc = useTRPC();
  const client = useQueryClient();
  const save = useMutation({
    ...trpc.admin.savePool.mutationOptions(),
    onSuccess: () =>
      client.invalidateQueries(trpc.admin.provisioningPools.queryFilter()),
  });
  const edit = save.variables;
  return (
    <div
      role="group"
      aria-label={pool.name}
      className="space-y-3 border-t pt-4 [overflow-wrap:anywhere]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{pool.name}</h3>
        <p role="status">
          {pool.enabled ? "On" : "Off"} · {pool.maxNodes}{" "}
          {pool.maxNodes === 1 ? "node" : "nodes"} · {rupees(pool.budgetPaise)}{" "}
          budget
        </p>
      </div>
      <div className="text-muted-foreground">
        <p>
          {pool.heldNodes} of {pool.maxNodes} slots used · {pool.pending}{" "}
          planned · {rupees(pool.heldPaise)} held
        </p>
        {pool.uncertain > 0 && <p>{pool.uncertain} awaiting confirmation</p>}
        <p>{planningStatus(pool)}</p>
      </div>
      {pool.existingHosts.map((host) => (
        <ExistingHost key={host.id} host={host} pool={pool} />
      ))}
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          save.mutate({
            id: pool.id,
            revision: pool.revision,
            enabled: data.has("enabled"),
            maxNodes: Number(data.get("limit")),
            budgetPaise: Math.round(Number(data.get("budget")) * 100),
            costApproved: data.has("approved"),
          });
        }}
      >
        <div className="flex flex-wrap items-end gap-3">
          <label className="w-28 space-y-1">
            Node limit
            <Input
              name="limit"
              type="number"
              min={1}
              max={4}
              defaultValue={pool.maxNodes}
              required
            />
          </label>
          <label className="min-w-32 max-w-48 flex-1 space-y-1">
            Budget (₹)
            <Input
              name="budget"
              type="number"
              min={0}
              max={21474836.47}
              step="0.01"
              defaultValue={pool.budgetPaise / 100}
              required
            />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2">
            <input
              name="enabled"
              type="checkbox"
              defaultChecked={pool.enabled}
            />
            Enable provisioning
          </label>
          {pool.costPaise > 0 ? (
            <label className="flex items-center gap-2">
              <input
                name="approved"
                type="checkbox"
                defaultChecked={pool.costApproved}
              />
              Approve {rupees(pool.costPaise)} per machine
            </label>
          ) : (
            <p>No machine cost</p>
          )}
          <Button size="sm" type="submit" disabled={save.isPending}>
            Save policy
          </Button>
        </div>
      </form>
      {edit && save.error?.data?.code === "PRECONDITION_REQUIRED" ? (
        <VerifyIdentity
          onCancel={save.reset}
          onVerified={() => save.mutate(edit)}
        />
      ) : (
        save.isError && <p role="alert">Reload and check the pool limits.</p>
      )}
    </div>
  );
}

export function Provisioning() {
  const trpc = useTRPC();
  const pools = useQuery(
    trpc.admin.provisioningPools.queryOptions(undefined, {
      retry: false,
      refetchInterval: (query) => (query.state.data?.length ? 2500 : false),
    }),
  );
  if (pools.isPending || pools.error?.data?.code === "FORBIDDEN") return null;
  return (
    <section
      aria-label="Machine provisioning"
      id="machine-provisioning"
      className="glass-panel space-y-4 p-5 text-sm sm:p-6"
    >
      <h2 className="text-xl font-semibold">Machine provisioning</h2>
      {pools.isError ? (
        <p role="alert">Pool status is unavailable.</p>
      ) : pools.data.length === 0 ? (
        <p className="text-muted-foreground">Off · No approved pools.</p>
      ) : (
        <>
          <p className="text-muted-foreground">
            Add approved hosts to meet waiting requests. Each host needs a
            separate check.
          </p>
          {pools.data.map((pool) => (
            <PoolSettings key={pool.id + pool.revision} pool={pool} />
          ))}
        </>
      )}
    </section>
  );
}
