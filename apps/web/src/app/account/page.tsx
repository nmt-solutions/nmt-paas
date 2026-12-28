"use client";

import { ConsoleLoading } from "@/components/console-loading";

import { useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useState } from "react";
import { ChevronDown, CreditCard } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { sizeLabel } from "@/lib/hardware";
import { useTRPC } from "@/trpc/client";
import type { AppRouter } from "@/trpc/routers/_app";
import { Hardware, SharedLimits, WaitingStarts, workloadNames } from "./limits";
import { Quotes } from "./quotes";
import { Notifications } from "./notifications";

const resetDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});
const hours = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 });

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
  const [showUnits, setShowUnits] = useState(false);
  const empty = usage.usedMilliCuMs === 0 && balance.reservedMilliCuMs === 0;

  const exact = showUnits && !empty;

  function amount(units: number) {
    if (exact) return units.toLocaleString("en-GB");
    return formatHours(units / 3_600_000_000) + " CU-hours";
  }

  return (
    <section
      aria-labelledby="usage"
      className="glass-panel p-5 text-sm tabular-nums sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="usage" className="text-lg font-semibold">
          Usage by project
        </h3>
        {empty ? (
          <Link
            href="/projects"
            className="font-medium text-primary hover:underline"
          >
            View projects
          </Link>
        ) : (
          <label className="flex cursor-pointer items-center gap-2 py-1 text-muted-foreground">
            <input
              className="accent-primary"
              type="checkbox"
              checked={exact}
              onChange={(event) => setShowUnits(event.target.checked)}
            />
            Exact units
          </label>
        )}
      </div>
      <p className="mt-1 text-muted-foreground">
        {usage.usedMilliCuMs === 0 && "No compute used this month. "}
        {exact
          ? "All values in milli-CU-milliseconds."
          : "One CU-hour is one compute unit running for an hour. Idle time counts. Stopped resources use none."}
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

function Allowance({ data }: { data: Plan }) {
  const hasPurchases = data.extensions.length > 0;
  const remaining =
    data.includedRemainingMilliCuMs + data.purchasedRemainingMilliCuMs;

  return (
    <>
      <p className="mt-6 font-brand text-xl font-medium tracking-tight tabular-nums sm:text-2xl">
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
    </>
  );
}

function PlanComparison({
  plans,
  packs,
  current,
}: {
  plans: Plan["billingPlans"];
  packs: Plan["extensionPacks"];
  current: Plan["plan"];
}) {
  return (
    <div className="mt-5 border-t pt-4">
      <h3 className="text-base font-semibold">Compare plans</h3>
      <ul className="mt-2 divide-y">
        {plans.map((plan) => (
          <li key={plan.name} className="py-2">
            {plan.name} · {hours.format(plan.monthlyCuHours)} CU-hours per month
            {plan.name === current && " · Current plan"}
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
              <p className="mt-2">
                Plan limits only. Check verified sizes in Hardware.
              </p>
            </details>
          </li>
        ))}
      </ul>
      {packs.length > 0 && (
        <p className="border-t py-2">
          One-time extensions ·{" "}
          {new Intl.ListFormat("en-GB", { type: "disjunction" }).format(
            packs.map((size) => hours.format(size)),
          )}{" "}
          CU-hours
        </p>
      )}
    </div>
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
    return <ConsoleLoading label="Loading account" />;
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
      className="grid w-full items-start gap-5 @4xl/main:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]"
    >
      <div className="grid min-w-0 gap-5">
        <div className="glass-panel min-w-0 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="plan" className="text-2xl font-semibold">
              {data.plan} plan
            </h2>
            {!data.plansOnly && (
              <Button
                variant="outline"
                size="sm"
                aria-expanded={billingOpen}
                aria-controls="billing"
                onClick={() => setBillingOpen(!billingOpen)}
              >
                <CreditCard aria-hidden="true" />
                Billing
                <ChevronDown
                  aria-hidden="true"
                  className={billingOpen ? "rotate-180" : ""}
                />
              </Button>
            )}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Shared across all projects
          </p>
          {!data.plansOnly && data.collection && (
            <p role="status" className="mt-3 text-sm font-medium">
              {data.collection.state === "provisional" && (
                <>
                  Renewal pending. Your {data.plan} allowance is provisional
                  until{" "}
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
            <div className="mt-4 space-y-2 rounded-xl bg-muted p-4 text-sm">
              <p role="status" className="font-semibold text-warning">
                Usage quota exhausted. Compute is paused across all projects.
              </p>
              <p>
                Data and queued work are saved. Eligible services resume after
                the monthly reset. Manual stops and holds stay in place.
              </p>
              {!data.plansOnly && !billingOpen && (
                <Button
                  size="sm"
                  aria-controls="billing"
                  onClick={() => {
                    setBillingOpen(true);
                    document.getElementById("billing")?.focus();
                  }}
                >
                  Review options
                </Button>
              )}
            </div>
          )}

          <Allowance data={data} />

          <div id="billing" tabIndex={-1} className="scroll-mt-28 text-sm">
            {!data.plansOnly && (
              <Quotes key={data.monthStart} expanded={billingOpen} />
            )}
            {(data.plansOnly || billingOpen) && (
              <PlanComparison
                plans={data.billingPlans}
                packs={data.extensionPacks}
                current={data.plan}
              />
            )}
          </div>
          <WaitingStarts waiting={data.capacity.waiting} />
        </div>
        <Notifications />
        <Hardware plan={data.plan} hardware={data.hardware} />
        <UsageBreakdown usage={data.usage} balance={data.balance} />
      </div>
      <SharedLimits limits={data.limits} allocation={data.capacity} />
    </section>
  );
}
