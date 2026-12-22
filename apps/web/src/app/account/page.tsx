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
      className="w-full max-w-xl rounded-2xl border border-[#dce2f2] bg-white p-5 text-[#17213b] [font-family:var(--font-geist-sans,system-ui),sans-serif] sm:p-7 dark:border-white/15 dark:bg-card dark:text-foreground"
    >
      <h2 id="plan" className="text-xl font-semibold">
        {data.plan} plan
      </h2>
      <p className="mt-1 text-sm text-[#53607b] dark:text-muted-foreground">
        Shared across all projects
      </p>
      <p className="mt-6 text-lg font-medium tabular-nums">
        {hours.format(data.usedCuHours)} of {hours.format(data.includedCuHours)}{" "}
        CU-hours used
      </p>
      <progress
        aria-label="Compute usage"
        className="mt-3 block h-2 w-full appearance-none overflow-hidden rounded-full bg-[#e6ebf9] accent-[#2b4cf2] dark:bg-white/15 [&::-moz-progress-bar]:bg-[#2b4cf2] [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-[#2b4cf2]"
        value={data.usedCuHours}
        max={data.includedCuHours}
      />
      <p className="mt-5 text-sm text-[#53607b] dark:text-muted-foreground">
        Resets{" "}
        <time dateTime={data.resetsAt}>
          {resetDate.format(new Date(data.resetsAt))} UTC
        </time>
      </p>
    </section>
  );
}
