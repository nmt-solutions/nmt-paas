"use client";

import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { useTRPC } from "@/trpc/client";
import { Button } from "@/components/ui/button";

const categories = {
  identity: "Identity",
  secret: "Secret access",
  command: "Commands",
  release: "Releases",
  billing: "Billing",
  backup: "Backups",
  policy: "Policy",
};

export function AuditHistory() {
  const trpc = useTRPC();
  const params = useSearchParams();
  const [before, setBefore] = useState<string>();
  const days = ([1, 7, 30] as const).find(
    (value) => String(value) === params.get("days"),
  );
  const category = (
    Object.keys(categories) as (keyof typeof categories)[]
  ).find((key) => key === params.get("audit"));
  const history = useQuery(
    trpc.admin.audit.queryOptions(
      {
        ...(category && { category }),
        ...(days && { days }),
        ...(before && { before }),
      },
      {
        retry: false,
        refetchInterval: 15000,
        refetchOnMount: "always",
        gcTime: 0,
      },
    ),
  );

  function filter(name: "audit" | "days", value: string) {
    setBefore(undefined);
    const url = new URL(window.location.href);
    if (value) url.searchParams.set(name, value);
    else url.searchParams.delete(name);
    window.history.replaceState(null, "", url);
  }

  if (history.error?.data?.code === "FORBIDDEN") return null;
  return (
    <section
      aria-label="Audit history"
      className="glass-panel space-y-4 p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Audit history</h2>
          <p className="text-sm text-muted-foreground">
            Your account and assigned infrastructure
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label>
            <span className="sr-only">Event type</span>
            <select
              className="h-9 rounded-md border bg-background px-2"
              value={category ?? ""}
              onChange={(event) => filter("audit", event.target.value)}
            >
              <option value="">All events</option>
              {Object.entries(categories).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="sr-only">Time period</span>
            <select
              className="h-9 rounded-md border bg-background px-2"
              value={days ?? ""}
              onChange={(event) => filter("days", event.target.value)}
            >
              <option value="">Last 365 days</option>
              <option value="1">Last 24 hours</option>
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
            </select>
          </label>
          <Button
            variant="outline"
            size="sm"
            disabled={history.isFetching}
            onClick={() => void history.refetch()}
          >
            Refresh history
          </Button>
        </div>
      </div>
      {history.isError ? (
        <p role="alert">History unavailable. Refresh to try again.</p>
      ) : history.isPending ? (
        <p>Checking history…</p>
      ) : !history.data.items.length ? (
        <p className="text-sm">No matching events.</p>
      ) : (
        <ol className="divide-y text-sm">
          {history.data.items.map((item) => (
            <li key={item.id} className="py-3 [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <span>
                  <strong className="font-semibold">{item.action}</strong> ·{" "}
                  {item.actor}
                </span>
                <time
                  className="text-muted-foreground"
                  dateTime={new Date(item.createdAt).toISOString()}
                >
                  {new Date(item.createdAt).toLocaleString()}
                </time>
              </div>
              <details className="mt-1 text-xs text-muted-foreground">
                <summary className="cursor-pointer text-primary">
                  Event details
                </summary>
                {item.projectId && (
                  <p>Project #{item.projectId} · Production</p>
                )}
                {item.appId && <p>App #{item.appId}</p>}
                {item.resourceId && <p>Resource {item.resourceId}</p>}
                {item.subjectId && <p>Record {item.subjectId}</p>}
                {item.revision !== null && <p>Version {item.revision}</p>}
                <p>Event {item.id}</p>
              </details>
            </li>
          ))}
        </ol>
      )}
      <div className="flex flex-wrap gap-2">
        {before && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setBefore(undefined)}
          >
            Newest events
          </Button>
        )}
        {history.isSuccess && history.data.older && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setBefore(history.data.items.at(-1)?.id)}
          >
            Older events
          </Button>
        )}
      </div>
    </section>
  );
}
