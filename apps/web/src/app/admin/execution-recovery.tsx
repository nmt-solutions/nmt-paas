"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { VerifyIdentity } from "@/components/auth/verify-identity";
import { Button } from "@/components/ui/button";
import { useTRPC } from "@/trpc/client";
import type { AppRouter } from "@/trpc/routers/_app";

type Incident =
  inferRouterOutputs<AppRouter>["admin"]["executionIncidents"][number];

function RecoveryRow({ incident }: { incident: Incident }) {
  const trpc = useTRPC();
  const client = useQueryClient();
  const recover = useMutation({
    ...trpc.admin.recoverExecution.mutationOptions(),
    // Invalidating marks the list stale and unmounts the verification dialog.
    onSettled: () =>
      client.refetchQueries(trpc.admin.executionIncidents.queryFilter()),
  });
  const { executionId, generation, sequence, confirmedAt, heartbeatAt } =
    incident;
  const selection = recover.variables;

  return (
    <div className="space-y-2 border-t pt-4 text-sm [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold">{incident.node}</h3>
          {confirmedAt ? (
            <p role="status">Stop confirmed · Hardware released</p>
          ) : (
            <p role="alert">{incident.reason} · Hardware held</p>
          )}
        </div>
        {incident.recoverable && (
          <Button
            size="sm"
            disabled={recover.isPending}
            onClick={() =>
              recover.mutate({ executionId, generation, sequence })
            }
          >
            {recover.isPending ? "Verifying…" : "Stop and verify"}
          </Button>
        )}
      </div>
      {!confirmedAt && !incident.recoverable && (
        <p>Keep this node isolated. Independent recovery is required.</p>
      )}
      <details className="text-muted-foreground">
        <summary className="cursor-pointer text-primary">
          Execution details
        </summary>
        <p className="font-mono text-xs">{executionId}</p>
        {generation && <p>Generation {generation}</p>}
        {heartbeatAt && (
          <p>Last heartbeat · {new Date(heartbeatAt).toLocaleString()}</p>
        )}
        <p>Time limit · {new Date(incident.expiresAt).toLocaleString()}</p>
        {confirmedAt && (
          <p>Verified · {new Date(confirmedAt).toLocaleString()}</p>
        )}
      </details>
      {selection && recover.error?.data?.code === "PRECONDITION_REQUIRED" ? (
        <VerifyIdentity
          onCancel={recover.reset}
          onVerified={() => recover.mutate(selection)}
        />
      ) : (
        recover.isError && (
          <p role="alert">Reload and check the current execution.</p>
        )
      )}
    </div>
  );
}

export function ExecutionRecovery() {
  const trpc = useTRPC();
  const incidents = useQuery(
    trpc.admin.executionIncidents.queryOptions(undefined, {
      retry: false,
      refetchInterval: 2500,
      refetchIntervalInBackground: true,
      staleTime: 10_000,
      refetchOnMount: "always",
    }),
  );
  if (incidents.isPending || incidents.error?.data?.code === "FORBIDDEN")
    return null;
  if (incidents.isSuccess && !incidents.data.length && !incidents.isStale)
    return null;
  const needsRecovery = incidents.data?.some((item) => !item.confirmedAt);
  return (
    <section
      aria-label="Execution recovery"
      className="glass-panel space-y-4 p-5 sm:p-6"
    >
      <h2 className="text-xl font-semibold">Execution recovery</h2>
      {incidents.isError || incidents.isStale ? (
        <p role="alert">Recovery status unavailable. Reload to check again.</p>
      ) : (
        <>
          {needsRecovery && (
            <p className="text-sm text-muted-foreground">
              Recovery required. Hardware stays reserved until the node confirms
              cleanup.
            </p>
          )}
          {incidents.data?.map((item) => (
            <RecoveryRow key={item.executionId} incident={item} />
          ))}
        </>
      )}
    </section>
  );
}
