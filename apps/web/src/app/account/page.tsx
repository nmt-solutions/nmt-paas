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
    </section>
  );
}
