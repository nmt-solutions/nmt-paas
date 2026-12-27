"use client";

import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";

const states = {
  live: "Running",
  stopped: "Stopped",
  queued: "Queued",
  cloning: "Getting source…",
  installing: "Installing…",
  building: "Building…",
  starting: "Starting…",
  failed: "Deployment failed",
  offline: "Host offline",
};
type Verdict = "passed" | "failed";
type Release = {
  id: number;
  operation: "deploy" | "stop";
  phase: keyof typeof states;
  createdAt: string;
  verdict: Verdict | null;
};
type App = {
  name: string;
  source: string;
  active: string | null;
  activeId: number | null;
  version: string;
  port: number;
  phase: keyof typeof states;
  verdict: Verdict | null;
  history: Release[];
};
const endpoint = "/api/private-apps";
const busy = (app: App) =>
  !["live", "stopped", "failed", "offline"].includes(app.phase);
const qa = (value: Verdict | null) =>
  value === "passed"
    ? "QA passed"
    : value === "failed"
      ? "QA failed"
      : "Awaiting QA";

async function loadApps(): Promise<App[]> {
  const response = await fetch(endpoint, { cache: "no-store" });
  if (!response.ok) throw Error("Couldn’t load deployments.");
  return response.json();
}

export function PrivateApps() {
  const [confirmStop, setConfirmStop] = useState<string | null>(null);
  const apps = useQuery({
    queryKey: ["private-apps"],
    queryFn: loadApps,
    retry: false,
    refetchInterval: (query) => (query.state.data?.some(busy) ? 3000 : 30000),
  });
  const change = useMutation({
    mutationFn: async ({
      app,
      action,
      verdict,
    }: {
      app: App;
      action: "deploy" | "stop" | "review";
      verdict?: Verdict;
    }) => {
      const { name, source, version } = app;
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name,
          source,
          version,
          action,
          stamp: Date.now(),
          ...(action === "review"
            ? { deploymentId: app.activeId, verdict }
            : {}),
        }),
      });
      if (!response.ok)
        throw Error(
          response.status === 409
            ? "This deployment changed. Check the latest version and try again."
            : "Couldn’t save the change. Try again.",
        );
    },
    onSettled: async () => {
      setConfirmStop(null);
      await apps.refetch();
    },
  });

  return (
    <section
      className="glass-panel p-5 sm:p-6"
      aria-label="Preview deployments"
    >
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Preview deployments</h2>
        <Button size="sm" variant="ghost" onClick={() => apps.refetch()}>
          Refresh
        </Button>
      </div>
      {apps.isError ? (
        <p role="alert">{apps.error.message}</p>
      ) : apps.isPending ? (
        <p role="status">Checking host…</p>
      ) : apps.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Waiting for the host to connect.
        </p>
      ) : (
        apps.data.map((app) => {
          const disabled =
            change.isPending || busy(app) || app.phase === "offline";
          const current = app.activeId;
          return (
            <article key={app.name} className="mt-4 space-y-4 border-t pt-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-medium">{app.name}</h3>
                  <p
                    role="status"
                    className="mt-1 text-sm text-muted-foreground"
                  >
                    {states[app.phase]}
                    {app.history[0] && " · #" + app.history[0].id}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {confirmStop === app.version ? (
                    <>
                      <Button
                        variant="ghost"
                        onClick={() => setConfirmStop(null)}
                      >
                        Cancel
                      </Button>
                      <Button
                        variant="destructive"
                        disabled={disabled}
                        onClick={() => change.mutate({ app, action: "stop" })}
                      >
                        Confirm stop
                      </Button>
                    </>
                  ) : (
                    <>
                      {current && (
                        <Button
                          variant="outline"
                          disabled={disabled}
                          onClick={() => setConfirmStop(app.version)}
                        >
                          Stop
                        </Button>
                      )}
                      <Button
                        disabled={disabled}
                        onClick={() => change.mutate({ app, action: "deploy" })}
                      >
                        {app.active === app.source
                          ? "Redeploy"
                          : "Build and deploy"}
                      </Button>
                    </>
                  )}
                </div>
              </div>
              {app.phase === "live" && current && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-muted/50 px-4 py-3">
                  <div>
                    <p role="status" className="text-sm font-medium">
                      {qa(app.verdict)} · #{current}
                    </p>
                    <a
                      href={`http://127.0.0.1:${app.port}/`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-primary underline underline-offset-4"
                    >
                      Open app via SSH
                    </a>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={disabled || app.verdict === "failed"}
                      onClick={() =>
                        change.mutate({
                          app,
                          action: "review",
                          verdict: "failed",
                        })
                      }
                    >
                      Mark failed
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={disabled || app.verdict === "passed"}
                      onClick={() =>
                        change.mutate({
                          app,
                          action: "review",
                          verdict: "passed",
                        })
                      }
                    >
                      Mark passed
                    </Button>
                  </div>
                </div>
              )}
              <details className="text-sm text-muted-foreground">
                <summary className="cursor-pointer">Recent deployments</summary>
                <p className="my-2 text-xs">
                  Approved source · {app.source.slice(0, 12)} · Host port{" "}
                  {app.port}
                </p>
                {app.history.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap justify-between gap-2 border-t py-2 text-xs"
                  >
                    <span>
                      #{item.id} · {new Date(item.createdAt).toLocaleString()}
                    </span>
                    <span>
                      {item.phase === "live"
                        ? "Deployed · " + qa(item.verdict)
                        : states[item.phase]}
                    </span>
                  </div>
                ))}
              </details>
            </article>
          );
        })
      )}
      {change.isError && (
        <p role="alert" className="mt-3 text-sm">
          {change.error.message}
        </p>
      )}
    </section>
  );
}
