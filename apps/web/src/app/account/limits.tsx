import Link from "next/link";
import { useState } from "react";
import { Cpu, HardDrive, ListOrdered, Network, Timer } from "lucide-react";
import type { inferRouterOutputs } from "@trpc/server";
import { Button } from "@/components/ui/button";
import { CapacityNotice } from "@/components/projects/capacity-notice";
import { capacity, sizeLabel } from "@/lib/hardware";
import type { AppRouter } from "@/trpc/routers/_app";

type Plan = inferRouterOutputs<AppRouter>["account"]["plan"];

const hardwareLabels = {
  frontend: "Frontend",
  backend: "Backend",
  database: "PostgreSQL",
  job: "Tasks",
  hook: "Hooks",
  build: "Builds",
} as const;

export function Hardware({ plan, hardware }: Pick<Plan, "plan" | "hardware">) {
  const { choices, unavailable } = hardware;
  const hasSizes = Object.values(choices).some((sizes) => sizes.length > 0);
  return (
    <section
      aria-labelledby="hardware"
      className="glass-panel min-w-0 p-5 text-sm sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="hardware" className="text-lg font-semibold">
          Hardware
        </h3>
        {hasSizes && (
          <Link
            href="/projects"
            className="font-medium text-primary hover:underline"
          >
            Manage in Projects
          </Link>
        )}
      </div>
      {unavailable.length > 0 && (
        <div className="my-3 rounded-xl bg-muted p-4">
          <ul className="space-y-2">
            {unavailable.map((item, index) => (
              <li key={index}>
                <Link
                  className="font-semibold text-primary hover:underline"
                  href={`/projects#project-${item.projectId}`}
                >
                  {item.project} · {item.service}
                </Link>
                <p>
                  {hardwareLabels[item.target]} ·{" "}
                  {item.entitled
                    ? "Size unverified"
                    : `Size unavailable on ${plan}`}
                </p>
              </li>
            ))}
          </ul>
          <p className="mt-2">
            Data retained. Choose compatible hardware in Projects or renew an
            eligible plan, then restart the service.
          </p>
        </div>
      )}
      {hardware.catalogOnly && <CapacityNotice />}
      {hasSizes ? (
        <details className="mt-1">
          <summary className="cursor-pointer py-1 font-medium text-primary">
            {hardware.catalogOnly ? "Plan sizes" : "Verified sizes"}
          </summary>
          <p className="mt-1 text-muted-foreground">
            These sizes fit your plan. Each start still needs capacity and
            compatible storage.
          </p>
          <dl className="mt-3 space-y-3">
            {Object.entries(hardwareLabels).map(([kind, label]) => {
              const sizes = choices[kind as keyof typeof choices];
              return (
                <div key={kind}>
                  <dt className="font-semibold">{label}</dt>
                  {sizes.length === 0 && (
                    <dd className="text-muted-foreground">No verified sizes</dd>
                  )}
                  {sizes.map((size) => (
                    <dd
                      key={size.profileId + "-" + size.storageBytes}
                      className="mt-1 tabular-nums text-muted-foreground"
                    >
                      {sizeLabel(size)} · {capacity(size.storageBytes)}{" "}
                      {["job", "hook", "build"].includes(kind)
                        ? "temporary"
                        : "data"}
                    </dd>
                  ))}
                </div>
              );
            })}
          </dl>
        </details>
      ) : (
        <p className="mt-1 text-muted-foreground">
          No verified sizes on {plan} yet.
        </p>
      )}
    </section>
  );
}

const time = new Intl.DateTimeFormat("en-GB", {
  timeStyle: "medium",
  dateStyle: "medium",
  timeZone: "UTC",
});

export const workloadNames = {
  frontend: "Frontend",
  backend: "Backend",
  build: "Build",
  database: "Database",
  "task-attempt": "Task",
  "customer-hook-attempt": "Hook",
  maintenance: "Maintenance",
};

export function WaitingStarts({
  waiting,
}: {
  waiting: Plan["capacity"]["waiting"];
}) {
  const total = waiting[0]?.total;
  if (!total) {
    return null;
  }

  return (
    <section
      className="mt-5 rounded-xl bg-muted px-4 py-3 text-sm"
      aria-labelledby="waiting"
    >
      <h3 id="waiting" className="font-semibold text-base">
        Waiting for capacity
      </h3>
      <p className="text-muted-foreground">
        These requests use no compute while they wait.
      </p>
      <ul className="divide-y">
        {waiting.map((item, index) => (
          <li key={index} className="py-2">
            <Link
              href={`/projects#project-${item.projectId}`}
              className="font-semibold text-primary hover:underline"
            >
              {item.project} · {item.service}
            </Link>
            <p>
              {workloadNames[item.workload]} ·{" "}
              {item.reason === "allowance"
                ? "Waiting for compute allowance"
                : item.reason === "storage"
                  ? "Waiting for persistent storage"
                  : item.reason === "account"
                    ? "Waiting for account capacity"
                    : "Waiting for available hardware"}
            </p>
            <p className="text-muted-foreground">
              Wait ends{" "}
              <time dateTime={item.deadline.toISOString()}>
                {time.format(item.deadline)} UTC
              </time>
            </p>
          </li>
        ))}
      </ul>
      {total > waiting.length && (
        <Link className="text-primary" href="/projects">
          Showing {waiting.length} of {total}. Open Projects for more.
        </Link>
      )}
    </section>
  );
}

function bytes(amount: number) {
  return `${amount.toLocaleString("en-GB")} ${amount === 1 ? "byte" : "bytes"}`;
}

const units = [
  { size: 1_000_000_000, label: "GB" },
  { size: 1_000_000, label: "MB" },
  { size: 1_000, label: "KB" },
];

function usage(amount: number, limit: number, exact: boolean) {
  const unit = units.find(({ size }) => amount >= size);
  if (exact || !unit) return bytes(amount);

  const rounded = Math.round((amount / unit.size) * 100) / 100;
  // Keep a nearly full allowance distinguishable from an exhausted one.
  if (amount !== limit && rounded === limit / unit.size) return bytes(amount);
  return `${rounded} ${unit.label}`;
}

function Limit({ amount, label }: { amount?: string | number; label: string }) {
  return (
    <li className="tabular-nums">
      {amount === undefined ? (
        "Up to "
      ) : (
        <>
          <strong className="font-semibold text-foreground">{amount}</strong>{" "}
          of{" "}
        </>
      )}
      <span>{label}</span>
    </li>
  );
}

export function SharedLimits({
  limits,
  allocation,
}: {
  limits: Plan["limits"];
  allocation: Plan["capacity"];
}) {
  const [exact, setExact] = useState(false);

  return (
    <section
      className="glass-panel min-w-0 p-5 text-sm sm:p-6"
      aria-labelledby="shared-limits"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <h3 id="shared-limits" className="text-lg font-semibold">
          Shared limits
        </h3>
        <Button
          type="button"
          variant="link"
          size="sm"
          className="px-0"
          onClick={() => setExact(!exact)}
        >
          {exact ? "Show summary" : "Show bytes"}
        </Button>
      </div>
      <p className="mt-1 text-muted-foreground">
        Unlimited projects, apps and job services. No creation fees or extra
        compute per project.
      </p>
      <div className="mt-4 grid gap-4 divide-y [&>*:not(:last-child)]:pb-4">
        <div>
          <h4 className="flex items-center gap-2 font-semibold">
            <Cpu className="size-4 text-primary" aria-hidden="true" />
            Compute
          </h4>
          <ul className="mt-1 space-y-1 text-muted-foreground">
            <Limit
              amount={allocation.activeCu}
              label={`${limits.maxActiveCu} CU active`}
            />
            <Limit
              amount={allocation.steadyCu}
              label={`${limits.maxSteadyLongLivedCu} CU for apps and databases`}
            />
            <Limit
              amount={allocation.builds}
              label={
                limits.maxConcurrentBuilds === 1
                  ? "1 build at a time"
                  : `${limits.maxConcurrentBuilds} builds at a time`
              }
            />
            <Limit
              amount={allocation.attempts}
              label={
                limits.maxConcurrentTasksAndHooks === 1
                  ? "1 task or hook at a time"
                  : `${limits.maxConcurrentTasksAndHooks} tasks or hooks at a time`
              }
            />
          </ul>
          <p className="mt-2 text-muted-foreground">
            Active capacity includes reservations.
          </p>
        </div>
        <div>
          <h4 className="flex items-center gap-2 font-semibold">
            <HardDrive className="size-4 text-primary" aria-hidden="true" />
            Storage
          </h4>
          {allocation.persistentBytes >= limits.maxPersistentDataBytes && (
            <p role="status" className="my-2 text-warning">
              Persistent storage is full. Release unused capacity before adding
              a disk.
            </p>
          )}
          {allocation.objectBytes >= limits.maxArtifactAndTaskObjectBytes && (
            <p role="status" className="my-2 text-warning">
              Artifact storage is full. Wait for cleanup to save more files and
              task data.
            </p>
          )}
          {!allocation.backupSpaceAvailable && (
            <p role="status" className="my-2 text-warning">
              Backup storage is full. Backups resume when space is available.
              Existing restore points keep their expiry dates.
            </p>
          )}
          <ul className="mt-1 space-y-1 text-muted-foreground">
            <Limit
              amount={
                exact
                  ? bytes(allocation.persistentBytes)
                  : capacity(allocation.persistentBytes)
              }
              label={`${capacity(limits.maxPersistentDataBytes)} persistent data`}
            />
            <Limit
              amount={
                exact
                  ? bytes(allocation.scratchBytes)
                  : capacity(allocation.scratchBytes)
              }
              label={`${capacity(limits.maxActiveScratchBytes)} temporary storage`}
            />
            <Limit
              amount={usage(
                allocation.objectBytes,
                limits.maxArtifactAndTaskObjectBytes,
                exact,
              )}
              label={`${capacity(limits.maxArtifactAndTaskObjectBytes)} artifacts and task data`}
            />
            <Limit
              amount={usage(
                allocation.backupBytes,
                limits.maxBackupObjectBytes,
                exact,
              )}
              label={`${capacity(limits.maxBackupObjectBytes)} backups`}
            />
          </ul>
          <p className="mt-2 text-muted-foreground">
            Persistent data includes selected storage and retained volumes.
          </p>
        </div>
        <div>
          <h4 className="flex items-center gap-2 font-semibold">
            <Network className="size-4 text-primary" aria-hidden="true" />
            Transfer limits
          </h4>
          {allocation.outboundBytes >= limits.monthlyPublicEgressBytes && (
            <p role="status" className="my-2 text-warning">
              Monthly transfer limit reached. Public responses and downloads
              resume at the next UTC reset. Compute is separate.
            </p>
          )}
          <ul className="mt-1 space-y-1 text-muted-foreground">
            <Limit
              amount={usage(
                allocation.outboundBytes,
                limits.monthlyPublicEgressBytes,
                exact,
              )}
              label={`${capacity(limits.monthlyPublicEgressBytes)} outbound per month`}
            />
            <Limit
              label={`${limits.maxPublicEgressMbpsPerInstance} Mbps outbound per instance`}
            />
          </ul>
        </div>
        <section aria-labelledby="task-queue">
          <h4 id="task-queue" className="flex items-center gap-2 font-semibold">
            <ListOrdered className="size-4 text-primary" aria-hidden="true" />
            Task queue
          </h4>
          <ul className="mt-1 space-y-1 text-muted-foreground">
            <Limit
              amount={allocation.queueSlots}
              label={`${limits.maxQueuedRuns.toLocaleString("en-GB")} slots`}
            />
            <Limit
              amount={usage(
                allocation.queueBytes,
                limits.maxQueuedPayloadBytes,
                exact,
              )}
              label={`${capacity(limits.maxQueuedPayloadBytes)} input`}
            />
          </ul>
          {allocation.queueSlots > 0 && (
            <p className="mt-2 text-muted-foreground">
              Includes paused runs and slots held for retries and hooks.
            </p>
          )}
        </section>
        <div>
          <h4 className="flex items-center gap-2 font-semibold">
            <Timer className="size-4 text-primary" aria-hidden="true" />
            Rate limits
          </h4>
          <ul className="mt-1 space-y-1 text-muted-foreground">
            <Limit
              label={`${limits.serviceCreationsPerHour} new services per hour`}
            />
            <Limit
              label={`${limits.managementRequestsPerMinute} management requests per minute`}
            />
          </ul>
        </div>
      </div>
    </section>
  );
}
