"use client";

import { useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { sizeLabel } from "@/lib/hardware";
import { useTRPC } from "@/trpc/client";
import type { AppRouter } from "@/trpc/routers/_app";
import { Quotes } from "./quotes";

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
const workloadNames = {
  frontend: "Frontend",
  backend: "Backend",
  database: "Database",
  build: "Build",
  "task-attempt": "Task",
  "customer-hook-attempt": "Hook",
};

function formatHours(value: number) {
  return value > 0 && value < 0.001 ? "<0.001" : hours.format(value);
}

type Plan = inferRouterOutputs<AppRouter>["account"]["plan"];

function computeHours(units: number) {
  return formatHours(units / 3_600_000_000);
}

function PurchasedCompute({
  extensions,
  purchasedRemainingMilliCuMs,
}: Pick<Plan, "extensions" | "purchasedRemainingMilliCuMs">) {
  return (
    <details className="mt-3 text-sm tabular-nums">
      <summary className="cursor-pointer font-medium text-primary">
        <span>Purchased compute</span>
        <span className="ml-2 inline-block font-normal text-foreground">
          {computeHours(purchasedRemainingMilliCuMs)} CU-hours left
        </span>
      </summary>
      <p className="mt-2 text-muted-foreground">
        Included hours are used first. Purchases with the earliest expiry are
        next.
      </p>
      <ul aria-label="Compute extensions" className="divide-y">
        {extensions.map((extension, index) => {
          const { expiresAt, expired, carryForwardMonths } = extension;
          return (
            <li key={index} className="py-2">
              <p>
                {computeHours(extension.remainingMilliCuMs)} of{" "}
                {computeHours(extension.grantedMilliCuMs)} CU-hours left
              </p>
              <p className="text-muted-foreground">
                {expired ? "Expired" : "Expires"}{" "}
                <time dateTime={expiresAt}>
                  {resetDate.format(new Date(expiresAt))} UTC
                </time>
                {" · "}
                {carryForwardMonths === 0
                  ? "No carry-forward"
                  : `Carries forward ${carryForwardMonths} ${carryForwardMonths === 1 ? "month" : "months"}`}
              </p>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function UsageBreakdown({ usage, balance }: Pick<Plan, "usage" | "balance">) {
  const [exact, setExact] = useState(false);
  function amount(units: number) {
    if (exact) return units.toLocaleString("en-GB");
    return formatHours(units / 3_600_000_000) + " CU-hours";
  }

  return (
    <section
      aria-labelledby="usage"
      className="mt-6 border-t pt-5 text-sm tabular-nums"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="usage" className="text-lg font-semibold">
          Usage by project
        </h3>
        <label className="flex cursor-pointer items-center gap-2 py-1 text-muted-foreground">
          <input
            className="accent-primary"
            type="checkbox"
            checked={exact}
            onChange={(event) => setExact(event.target.checked)}
          />
          Exact units
        </label>
      </div>
      <p className="mt-1 text-muted-foreground">
        {exact
          ? "All values in milli-CU-milliseconds."
          : "Includes idle time while resources are running."}
      </p>
      <div className="mt-3 divide-y">
        {usage.projects.map((project) => (
          <details key={project.id} className="py-3">
            <summary className="cursor-pointer font-medium marker:text-muted-foreground">
              <span className="float-right ml-2">
                {amount(project.usedMilliCuMs)}
              </span>
              <span className="wrap-anywhere">
                {project.name ?? "Former project"}
              </span>
            </summary>
            <dl className="mt-3 space-y-2 pl-4 text-muted-foreground">
              {project.resources.map((resource) => (
                <div
                  key={resource.serviceId + resource.workload}
                  className="flex flex-wrap justify-between gap-x-2"
                >
                  <dt className="wrap-anywhere">
                    {resource.name ?? "Former service"} ·{" "}
                    {workloadNames[resource.workload]}
                  </dt>
                  <dd className="ml-auto">{amount(resource.usedMilliCuMs)}</dd>
                </div>
              ))}
            </dl>
          </details>
        ))}
        {usage.unattributedMilliCuMs > 0 && (
          <div className="py-3">
            <div className="flex flex-wrap justify-between gap-2">
              <span>Earlier usage</span>
              <span>{amount(usage.unattributedMilliCuMs)}</span>
            </div>
            <p className="mt-1 text-muted-foreground">
              Project details weren’t recorded.
            </p>
          </div>
        )}
        {exact && (
          <dl className="space-y-2 pt-3">
            <div className="flex flex-wrap justify-between gap-2 font-semibold">
              <dt>Total used</dt>
              <dd>{amount(usage.usedMilliCuMs)}</dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <dt>Reserved</dt>
              <dd>{amount(balance.reservedMilliCuMs)}</dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <dt>Available</dt>
              <dd>{amount(balance.availableMilliCuMs)}</dd>
            </div>
          </dl>
        )}
      </div>
    </section>
  );
}

export default function AccountPage() {
  const trpc = useTRPC();
  const [billingOpen, setBillingOpen] = useState(false);
  const { data, isPending, isError, refetch } = useQuery(
    trpc.account.plan.queryOptions(undefined, {
      staleTime: 0,
      refetchInterval: 15000,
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
  const hasPurchases = data.extensions.length > 0;
  const remaining =
    data.includedRemainingMilliCuMs + data.purchasedRemainingMilliCuMs;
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
      {data.collection && (
        <p role="status" className="mt-3 text-sm font-medium">
          {data.collection.state === "provisional" && (
            <>
              Renewal pending. Your {data.plan} allowance is provisional until{" "}
              <time dateTime={data.collection.deadline}>
                {resetDate.format(new Date(data.collection.deadline))} UTC
              </time>
              . No extra charge for grace.
            </>
          )}
          {data.collection.state === "fallback" &&
            "Renewal grace ended. This month’s usage still counts. There’s no extra charge for grace."}
          {data.collection.state === "settled" &&
            "Renewal payment confirmed. This month’s usage is included below."}
        </p>
      )}
      {data.exhausted && (
        <p role="status" className="mt-4 text-sm font-medium">
          Usage quota exhausted. Compute is paused across all projects. Your
          data and queued work are saved.
        </p>
      )}
      <p className="mt-7 font-brand text-xl font-medium tracking-tight tabular-nums sm:text-2xl">
        {formatHours(data.usedCuHours)}{" "}
        {hasPurchases
          ? "CU-hours used this month"
          : `of ${hours.format(data.includedCuHours)} CU-hours used`}
      </p>
      <progress
        aria-label="Compute usage"
        className="mt-3 block h-2 w-full appearance-none overflow-hidden rounded-full bg-accent accent-primary [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-primary"
        value={data.usedCuHours}
        max={data.usedCuHours + remaining / 3_600_000_000}
      />
      <p className="mt-3 text-sm tabular-nums">
        {computeHours(data.balance.availableMilliCuMs)} CU-hours available
        {data.balance.reservedMilliCuMs > 0 && (
          <span className="text-muted-foreground">
            {" · "}
            {computeHours(data.balance.reservedMilliCuMs)} reserved
          </span>
        )}
      </p>
      <p className="mt-1 text-sm text-muted-foreground">
        {hasPurchases && (
          <span className="block tabular-nums">
            {computeHours(data.includedRemainingMilliCuMs)} of{" "}
            {hours.format(data.includedCuHours)} included CU-hours left
          </span>
        )}
        Resets{" "}
        <time dateTime={data.resetsAt}>
          {resetDate.format(new Date(data.resetsAt))} UTC
        </time>
      </p>
      {hasPurchases && (
        <PurchasedCompute
          extensions={data.extensions}
          purchasedRemainingMilliCuMs={data.purchasedRemainingMilliCuMs}
        />
      )}
      <details
        className="mt-3 text-sm"
        onToggle={(event) => setBillingOpen(event.currentTarget.open)}
      >
        <summary className="cursor-pointer font-medium text-primary">
          Billing
        </summary>
        <ul className="mt-2 divide-y">
          {data.billingPlans.map((plan) => (
            <li key={plan.name} className="py-2">
              {plan.name} · {hours.format(plan.monthlyCuHours)} CU-hours per
              month
              {plan.name === data.plan && " · Current plan"}
              <details className="mt-1 text-muted-foreground">
                <summary className="cursor-pointer text-primary">
                  {plan.name} profiles
                </summary>
                <p className="mt-2 font-medium text-foreground">
                  Apps, tasks and hooks
                </p>
                <ul
                  aria-label="Apps, tasks and hooks"
                  className="mt-1 grid gap-x-3 gap-y-1 tabular-nums sm:grid-cols-2"
                >
                  {plan.appSizes.map((size) => (
                    <li key={size.profileId}>{sizeLabel(size)}</li>
                  ))}
                </ul>
                <p className="mt-2">Builds · {sizeLabel(plan.buildSize)}</p>
                <p>PostgreSQL · {plan.postgresSizes.join(", ")} CU</p>
                <p className="mt-2">Available sizes depend on the host.</p>
              </details>
            </li>
          ))}
        </ul>
        <p className="border-t py-2">
          One-time extensions ·{" "}
          {new Intl.ListFormat("en-GB", { type: "disjunction" }).format(
            data.extensionPacks.map((size) => hours.format(size)),
          )}{" "}
          CU-hours
        </p>
        {billingOpen && <Quotes />}
      </details>
      {(data.usage.usedMilliCuMs > 0 || data.balance.reservedMilliCuMs > 0) && (
        <UsageBreakdown usage={data.usage} balance={data.balance} />
      )}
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
