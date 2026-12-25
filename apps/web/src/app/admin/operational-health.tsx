"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useTRPC } from "@/trpc/client";
import { ExecutionRecovery } from "./execution-recovery";
import type { NodeInventory } from "./workload-nodes";

const issues = {
  payment: {
    title: "Payment needs review",
    guidance:
      "Check the order against settlement records before taking another payment.",
    href: "/account",
    action: "Review billing",
  },
  runtime: {
    title: "Runtime needs recovery",
    guidance: "Keep hardware reserved until the stop is confirmed.",
    href: "#execution-recovery",
    action: "Review execution",
  },
  quarantine: {
    title: "Node in quarantine",
    guidance: "Keep the node isolated until independent clearance.",
    href: null,
    action: "Review node",
  },
  preflight: {
    title: "Node needs a check",
    guidance:
      "Verify the host and approved runtime before checking capacity again.",
    href: null,
    action: "Review preflight",
  },
  quota: {
    title: "Compute allowance exhausted",
    guidance: "Check the next reset or add compute from Account.",
    href: "/account",
    action: "View allowance",
  },
  provisioning: {
    title: "Provisioning needs review",
    guidance:
      "Check the existing operation and cleanup evidence before retrying.",
    href: "#machine-provisioning",
    action: "Review machines",
  },
  held: {
    title: "Machine slot held",
    guidance:
      "Identity removed. Keep the machine isolated pending independent review.",
    href: "#machine-provisioning",
    action: "Review holds",
  },
  notification: {
    title: "Email delivery needs review",
    guidance: "Check Notifications and confirm delivery before retrying.",
    href: "/account",
    action: "Review notifications",
  },
  backup: {
    title: "Backup failed or unavailable",
    guidance:
      "Review backup storage and archive access, then check the backup in Hardware.",
    href: "/projects",
    action: "Open projects",
  },
  archive: {
    title: "Recovery history interrupted",
    guidance:
      "Check the database recovery window and verify the latest base backup.",
    href: "/projects",
    action: "Review database",
  },
};

export function OperationalHealth({ nodes }: { nodes: NodeInventory }) {
  const trpc = useTRPC();
  const health = useQuery(
    trpc.admin.health.queryOptions(undefined, {
      retry: false,
      refetchInterval: 5000,
    }),
  );
  // Use the operator's recovery decision, including assignment changes and
  // command grace periods, for both the summary and the stop controls.
  const recovery = useQuery(
    trpc.admin.executionIncidents.queryOptions(undefined, {
      retry: false,
      refetchInterval: 2500,
      refetchIntervalInBackground: true,
      staleTime: 10_000,
      refetchOnMount: "always",
    }),
  );
  if (
    health.error?.data?.code === "FORBIDDEN" ||
    recovery.error?.data?.code === "FORBIDDEN" ||
    nodes.error?.data?.code === "FORBIDDEN"
  )
    return null;
  const incidents =
    recovery.isSuccess && !recovery.isStale ? recovery.data : undefined;
  const inventory = nodes.isSuccess && !nodes.isStale ? nodes.data : undefined;
  const signals = {
    ...(health.isSuccess && health.data),
    runtime: incidents?.find((incident) => !incident.confirmedAt)?.executionId,
    quarantine: inventory?.find((node) => node.quarantined)?.id,
    preflight: inventory?.find(
      (node) =>
        node.enrolled &&
        !node.revoked &&
        !node.retiring &&
        !node.draining &&
        !node.quarantined &&
        !node.checking &&
        !node.capacity,
    )?.id,
  };
  const active = (Object.keys(issues) as (keyof typeof issues)[]).filter(
    (key) => signals[key],
  );

  return (
    <>
      <section
        aria-label="Operational health"
        className="glass-panel space-y-3 p-5 text-sm sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl font-semibold">Operational health</h2>
          <Button
            variant="outline"
            size="sm"
            disabled={
              health.isFetching || recovery.isFetching || nodes.isFetching
            }
            onClick={() => {
              void health.refetch();
              void recovery.refetch();
              void nodes.refetch();
            }}
          >
            Check again
          </Button>
        </div>
        {health.data?.recoveryTime && (
          <div className="space-y-1 border-t pt-3">
            <h3 className="font-semibold">Management database restored</h3>
            <p className="text-muted-foreground">
              {health.data.recoveryTime.toLocaleString()}
              {" \u00b7 "}Review held work and check nodes before resuming.
            </p>
          </div>
        )}
        {health.isError ||
        nodes.isError ||
        (nodes.isSuccess && nodes.isStale) ||
        recovery.isError ||
        (recovery.isSuccess && recovery.isStale) ? (
          <p role="alert">Some checks are unavailable. Check again.</p>
        ) : health.isPending || recovery.isPending || nodes.isPending ? (
          <p>Checking operations…</p>
        ) : active.length === 0 ? (
          <p className="text-muted-foreground">
            No current incidents in your scope.
          </p>
        ) : null}
        {active.map((key) => {
          const issue = issues[key];
          return (
            <div
              key={key}
              className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 [overflow-wrap:anywhere]"
            >
              <div>
                <h3 className="font-semibold">{issue.title}</h3>
                <p className="text-muted-foreground">{issue.guidance}</p>
                {key !== "quota" && (
                  <details className="mt-1 text-xs text-muted-foreground">
                    <summary className="cursor-pointer text-primary">
                      Incident reference
                    </summary>
                    {signals[key]}
                  </details>
                )}
              </div>
              <Link
                className="font-semibold text-primary hover:underline"
                href={issue.href ?? `#node-${signals[key]}`}
              >
                {issue.action}
              </Link>
            </div>
          );
        })}
      </section>
      {!recovery.isPending && <ExecutionRecovery incidents={incidents} />}
    </>
  );
}
