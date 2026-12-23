"use client";

import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useTRPC } from "@/trpc/client";

const resetDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});
const hours = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 });
const gigabyte = 1_000_000_000;

export default function AccountPage() {
  const trpc = useTRPC();
  const { data, isPending, isError, refetch } = useQuery(
    trpc.account.plan.queryOptions(undefined, {
      staleTime: 0,
      gcTime: 0,
      retry: false,
    }),
  );

  if (isPending) {
    return <p role="status">Loading account…</p>;
  }

  if (isError) {
    return (
      <div className="space-y-3">
        <p role="alert">Account details are unavailable.</p>
        <Button variant="outline" onClick={() => refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  const { limits } = data;
  const groups = [
    {
      title: "Compute",
      values: [
        `${limits.maxActiveCu} CU active`,
        `${limits.maxSteadyLongLivedCu} CU for apps and databases`,
        limits.maxConcurrentBuilds === 1
          ? "1 build at a time"
          : `${limits.maxConcurrentBuilds} builds at a time`,
        limits.maxConcurrentTasksAndHooks === 1
          ? "1 task or hook at a time"
          : `${limits.maxConcurrentTasksAndHooks} tasks or hooks at a time`,
      ],
    },
    {
      title: "Storage",
      values: [
        `${limits.maxPersistentDataBytes / gigabyte} GB persistent data`,
        `${limits.maxArtifactAndTaskObjectBytes / gigabyte} GB artifacts and task data`,
        `${limits.maxBackupObjectBytes / gigabyte} GB backups`,
        `${limits.maxActiveScratchBytes / gigabyte} GB temporary storage`,
      ],
    },
    {
      title: "Transfer",
      values: [
        `${limits.monthlyPublicEgressBytes / gigabyte} GB outbound per month`,
        `${limits.maxPublicEgressMbpsPerInstance} Mbps outbound per instance`,
      ],
    },
    {
      title: "Rate limits",
      values: [
        `${limits.serviceCreationsPerHour} new services per hour`,
        `${limits.managementRequestsPerMinute} management requests per minute`,
      ],
    },
  ];

  return (
    <section
      aria-labelledby="plan"
      className="glass-panel w-full max-w-2xl p-6 sm:p-8"
    >
      <h2 id="plan" className="text-xl font-semibold">
        {data.plan} plan
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Shared across all projects
      </p>
      <p className="mt-7 font-brand text-xl font-medium tracking-tight tabular-nums sm:text-2xl">
        {hours.format(data.usedCuHours)} of {hours.format(data.includedCuHours)}{" "}
        CU-hours used
      </p>
      <progress
        aria-label="Compute usage"
        className="mt-3 block h-2 w-full appearance-none overflow-hidden rounded-full bg-accent accent-primary [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-primary"
        value={data.usedCuHours}
        max={data.includedCuHours}
      />
      <p className="mt-5 text-sm text-muted-foreground">
        Resets{" "}
        <time dateTime={data.resetsAt}>
          {resetDate.format(new Date(data.resetsAt))} UTC
        </time>
      </p>
      <h3 className="mt-7 border-t pt-5 text-lg font-semibold">
        Shared limits
      </h3>
      <p className="mt-1 text-sm text-muted-foreground">
        There’s no account limit on the number of projects or services. Adding
        them doesn’t increase your compute allowance.
      </p>
      <dl className="mt-3 grid gap-5 text-sm sm:grid-cols-2">
        {groups.map(({ title, values }) => (
          <div key={title} className="space-y-1">
            <dt className="font-semibold">{title}</dt>
            {values.map((value) => (
              <dd key={value} className="text-muted-foreground tabular-nums">
                {value}
              </dd>
            ))}
          </div>
        ))}
      </dl>
    </section>
  );
}
