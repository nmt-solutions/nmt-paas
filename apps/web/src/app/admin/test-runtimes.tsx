"use client";

import { useQuery, useMutation } from "@tanstack/react-query";
import { useTRPC } from "@/trpc/client";
import { Button } from "@/components/ui/button";
import { VerifyIdentity } from "@/components/auth/verify-identity";

const descriptions = {
  running: "Running",
  stopped: "Stopped",
  unknown: "Outcome unknown. Inspect again before making changes.",
  denied: "Access denied. Check runtime ownership.",
};

const pendingDescriptions = {
  inspect: "Inspecting…",
  start: "Starting…",
  stop: "Stopping…",
};

export function TestRuntimes() {
  const trpc = useTRPC();
  const runtimes = useQuery(
    trpc.admin.runtimes.queryOptions(undefined, { retry: false, staleTime: 0 }),
  );
  const operation = useMutation({
    ...trpc.admin.operate.mutationOptions(),
    onSettled: async () => {
      await runtimes.refetch();
    },
  });
  const selection = operation.variables;
  if (runtimes.error?.data?.code === "FORBIDDEN" || runtimes.isPending)
    return null;
  return (
    <section className="glass-panel space-y-4 p-5 sm:p-6">
      <h2 className="text-xl font-semibold">Test runtimes</h2>
      {runtimes.isError ? (
        <p role="alert">Runtime status is unavailable.</p>
      ) : (
        runtimes.data.length === 0 && (
          <p className="text-sm text-muted-foreground">No approved runtimes.</p>
        )
      )}
      {runtimes.isSuccess &&
        runtimes.data.map(
          ({ targetId, runtimeId, deploymentId, hostId, last }) => {
            const isPending =
              operation.isPending &&
              selection?.targetId === targetId &&
              selection.runtimeId === runtimeId;
            const status = last ? descriptions[last.state] : "Not inspected";
            const run = (action: "inspect" | "start" | "stop") =>
              operation.mutate({
                action,
                targetId,
                runtimeId,
                previous: last?.id ?? null,
              });
            return (
              <div
                key={targetId + runtimeId}
                className="flex flex-wrap items-center justify-between gap-3 border-t pt-4 text-sm [overflow-wrap:anywhere]"
              >
                <div className="space-y-1">
                  <h3 className="font-semibold">Deployment #{deploymentId}</h3>
                  <p role="status">
                    {isPending ? pendingDescriptions[selection.action] : status}
                  </p>
                  <details>
                    <summary className="cursor-pointer text-primary">
                      Runtime details
                    </summary>
                    <p>
                      {hostId} · {runtimeId}
                    </p>
                    {last && (
                      <p>
                        {last.action} · {last.startedAt.toISOString()} ·{" "}
                        {last.id}
                      </p>
                    )}
                  </details>
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    disabled={operation.isPending}
                    onClick={() => run("inspect")}
                  >
                    Inspect
                  </Button>
                  {last?.state === "running" && (
                    <Button
                      variant="outline"
                      disabled={operation.isPending}
                      onClick={() => run("stop")}
                    >
                      Stop
                    </Button>
                  )}
                  {last?.state === "stopped" && (
                    <Button
                      variant="outline"
                      disabled={operation.isPending}
                      onClick={() => run("start")}
                    >
                      Start
                    </Button>
                  )}
                </div>
              </div>
            );
          },
        )}
      {selection && operation.error?.data?.code === "PRECONDITION_REQUIRED" ? (
        <VerifyIdentity
          onCancel={operation.reset}
          onVerified={() => operation.mutate(selection)}
        />
      ) : (
        operation.isError && (
          <p role="alert">
            Could not verify this runtime. Reload and check its status.
          </p>
        )
      )}
    </section>
  );
}
