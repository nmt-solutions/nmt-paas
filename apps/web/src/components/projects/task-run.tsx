"use client";

import { useMutation } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import superjson from "superjson";
import { Button } from "@/components/ui/button";
import type { TaskInspection } from "@/services/task-result";
import { useTRPC } from "@/trpc/client";
import { CompatibilityActions } from "./job-history";
import {
  AttemptHistory,
  CancelRun,
  HoldNotice,
  HookHistory,
  retryLabel,
  runLabel,
  TaskData,
} from "./job-tasks";

function Versions({ run }: { run: TaskInspection }) {
  const api = run.apiAtAcceptance;
  return (
    <details className="min-w-0">
      <summary className="cursor-pointer font-medium">Versions</summary>
      <dl className="mt-3 grid min-w-0 gap-1 text-xs text-muted-foreground">
        <dt>Job release · Version {run.version}</dt>
        <dd className="font-mono">{run.releaseId}</dd>
        <dt className="mt-2">Commit</dt>
        <dd className="font-mono">{run.commit}</dd>
        <dt className="mt-2">API when accepted</dt>
        <dd>
          {!api ? (
            "Version not recorded"
          ) : api.linked ? (
            <>
              {api.name} · {api.commit ?? "Awaiting first release"}
              {api.releaseId && <code className="block">{api.releaseId}</code>}
            </>
          ) : (
            "No linked API"
          )}
        </dd>
      </dl>
    </details>
  );
}

function Review({ run }: { run: TaskInspection }) {
  const trpc = useTRPC();
  const resume = useMutation(
    trpc.project.changeJobCompatibility.mutationOptions(),
  );
  return (
    <div className="grid gap-2 border-t pt-4">
      <h2 className="text-base font-semibold">Compatibility review needed</h2>
      <CompatibilityActions
        reviewOnly
        item={{
          label: "Version " + run.version,
          held: true,
          apiChange: run.apiChange ?? undefined,
          compatibility: run.compatibility,
        }}
        pending={resume.isPending || resume.isSuccess}
        submit={() =>
          resume.mutate({ ...run.compatibility.target, action: "resume" })
        }
      />
      {resume.isError && <p role="alert">{resume.error.message}</p>}
    </div>
  );
}

function RunDetails({ run }: { run: TaskInspection }) {
  const review =
    run.retryHold === "compatibility" || run.hookHold === "compatibility";
  return (
    <section
      aria-label="Task run"
      className="glass-panel grid min-w-0 gap-4 p-4 text-sm wrap-anywhere sm:p-6"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <p className="text-xs text-muted-foreground">
            {run.service} · Version {run.version}
          </p>
          <h1 className="text-xl font-semibold">
            {run.taskId} · {runLabel(run)}
          </h1>
        </div>
        {run.canCancel && <CancelRun runId={run.id} />}
      </header>
      <div className="grid gap-1 text-muted-foreground">
        <p>Deadline {run.deadline.toLocaleString()}</p>
        <p>
          Accepted {run.acceptedAt.toLocaleString()} ·{" "}
          {retryLabel(run.retryLimit)}
        </p>
        <code className="text-xs">{run.id}</code>
        {run.accessRevoked && (
          <p>
            Task access revoked{run.retryingCleanup && " · Retrying cleanup"}
          </p>
        )}
        {run.retryHold && run.retryHold !== "compatibility" && (
          <HoldNotice run={run} />
        )}
      </div>
      {review && <Review key={run.compatibility.target.review} run={run} />}
      <div className="grid min-w-0 gap-3 border-t pt-4">
        {run.status === "succeeded" && !run.expired && <TaskData id={run.id} />}
        <AttemptHistory run={run} inspect />
        <HookHistory run={run} inspect />
        {run.expired ? (
          <p>
            {run.status === "succeeded"
              ? "Input and result expired"
              : "Input expired"}
          </p>
        ) : (
          run.expiresAt && (
            <p className="text-xs text-muted-foreground">
              Task data expires {run.expiresAt}
            </p>
          )
        )}
        <Versions run={run} />
      </div>
      <div className="grid min-w-0 gap-2 border-t pt-4">
        <h2 className="text-base font-semibold">Run log</h2>
        {run.expiredLogs && (
          <p className="text-xs text-muted-foreground">
            Earlier attempt logs expired.
          </p>
        )}
        <div
          role="log"
          aria-label="Run log"
          className="grid max-h-72 gap-2 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs"
        >
          {run.log.length
            ? run.log.map((entry, index) => (
                <p key={index}>
                  <span className="mr-2 text-muted-foreground">
                    {new Date(entry.at).toLocaleString()}
                  </span>
                  {entry.message}
                </p>
              ))
            : "No retained events."}
        </div>
      </div>
    </section>
  );
}

export function TaskRun({ runId }: { runId: string }) {
  const [run, setRun] = useState<TaskInspection | null>(null);
  const [status, setStatus] = useState("Connecting…");
  const [connection, setConnection] = useState(0);

  useEffect(() => {
    const source = new EventSource(
      "/api/jobs/runs/" + encodeURIComponent(runId),
    );
    let timer: number;

    function unavailable() {
      window.clearTimeout(timer);
      source.close();
      setRun(null);
      setStatus("Run unavailable. Check your access.");
    }

    source.addEventListener("unavailable", unavailable);
    source.onmessage = (event) => {
      const next = superjson.parse<TaskInspection>(event.data);
      if (next.id !== runId) return unavailable();
      setRun(next);
      setStatus("Live");
      // A half-open socket must not leave a stale result or action visible.
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        source.close();
        setRun(null);
        setStatus("Reconnecting…");
        setConnection((previous) => previous + 1);
      }, 12000);
    };
    source.onerror = () => {
      window.clearTimeout(timer);
      if (source.readyState === EventSource.CLOSED) return unavailable();
      setRun(null);
      setStatus("Reconnecting…");
    };
    return () => {
      window.clearTimeout(timer);
      source.close();
    };
  }, [connection, runId]);

  return (
    <div className="mx-auto grid max-w-2xl min-w-0 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <Link
          href="/projects"
          className="inline-flex items-center gap-1.5 hover:text-foreground"
        >
          <ArrowLeft className="size-4" /> Projects
        </Link>
        <span role="status">{status}</span>
      </div>
      {run ? (
        <RunDetails run={run} />
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="justify-self-start"
          onClick={() => setConnection(connection + 1)}
        >
          Reconnect
        </Button>
      )}
    </div>
  );
}
