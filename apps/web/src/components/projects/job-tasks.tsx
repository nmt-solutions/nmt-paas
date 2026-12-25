import { skipToken, useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@/trpc/routers/_app";
import { useTRPC } from "@/trpc/client";
import type { ServiceHardware } from "@repo/database/schema";
import { selectStyle, sizeLabel } from "./hardware-settings";
import { SubmitTask } from "./submit-task";
import { apiChangeLabel } from "./job-history";
import { ScheduleList, ScheduleTime, type Schedules } from "./task-schedules";

type Registration = NonNullable<
  inferRouterOutputs<AppRouter>["project"]["releaseStatus"]["registration"]
>;

type Consumer = Registration["consumers"][number];
type RecentRun =
  inferRouterOutputs<AppRouter>["project"]["releaseStatus"]["recentRuns"][number];

const runLabels = {
  queued: "Queued",
  starting: "Starting",
  running: "Running",
  waiting: "Waiting",
  checkpointed: "Checkpoint saved",
  finishing: "Cleaning up",
  cancelled: "Cancelled",
  cancelling: "Cancelling",
  succeeded: "Succeeded",
  failed: "Failed",
  interrupted: "Interrupted · Review before running again",
  expired: "Deadline passed",
  recovery: "Recovery required · Hardware held",
};

export function retryLabel(limit: number) {
  if (!limit) return "Retries off";
  return `Up to ${limit} ${limit === 1 ? "retry" : "retries"}`;
}

export function runLabel(run: RecentRun) {
  if (run.status === "waiting") return runLabels.waiting;
  if (run.status === "running" && run.attempts.at(-2)?.decision === "resume")
    return "Resumed";
  if (run.status === "expired") return runLabels.expired;
  if (run.retryHold) return run.attempts.length ? "Retry paused" : "Paused";
  if (run.state === "queued" && run.attempts.length) return "Retry queued";
  return runLabels[run.status];
}

export function CancelRun({
  runId,
  refresh,
}: {
  runId: string;
  refresh?: () => Promise<unknown>;
}) {
  const cancel = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/jobs/runs", {
        method: "DELETE",
        signal: AbortSignal.timeout(15_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId }),
      });
      if (!response.ok) throw new Error();
    },
    onSettled: async () => {
      await refresh?.();
    },
  });
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="justify-self-start"
        disabled={cancel.isPending || cancel.isSuccess}
        onClick={() => cancel.mutate()}
      >
        Cancel run
      </Button>
      {cancel.isError && (
        <span role="alert">
          Couldn’t confirm cancellation. Check access and retry.
        </span>
      )}
    </>
  );
}

function AttemptTime({ value }: { value: string }) {
  return <time dateTime={value}>{new Date(value).toLocaleString()}</time>;
}

export function HoldNotice({ run }: { run: RecentRun }) {
  const hold = run.retryHold ?? run.hookHold;
  if (!hold) return null;
  if (hold === "allowance") return <span>Compute allowance used up</span>;
  if (hold === "dependency") return <span>Waiting for a dependency</span>;
  return (
    <span className="text-muted-foreground">
      Compatibility review needed
      {run.externalChange && " · External API changed"}
      {run.apiChange && ` · ${apiChangeLabel(run.apiChange)}`}
      {run.heldByVersion && ` · Version ${run.heldByVersion} was published`}
    </span>
  );
}

export function AttemptHistory({
  run,
  inspect = false,
}: {
  run: RecentRun;
  inspect?: boolean;
}) {
  const latest = run.attempts.at(-1);
  if (!latest) return null;
  const waiting = run.status === "queued" && latest.retryAt;
  const saved = run.attempts
    .slice()
    .reverse()
    .find((attempt) => attempt.outcome === "checkpointed");
  return (
    <>
      {run.status === "waiting" && latest.resumeAt && (
        <span>
          Hardware released ·{" "}
          {run.retryHold ? "Scheduled for" : "Eligible from"}{" "}
          <AttemptTime value={latest.resumeAt} />
        </span>
      )}
      {waiting && !run.retryHold && (
        <span>
          Eligible from <AttemptTime value={waiting} />
        </span>
      )}
      {latest.decision === "exhausted" && <span>Retries exhausted</span>}
      {!inspect && latest.decision === "off" && <span>Retries off</span>}
      {saved && run.expired && <span>Checkpoint expired</span>}
      {saved && !run.expired && (
        <TaskData key={saved.number} id={run.id} checkpoint={saved.number} />
      )}
      <AttemptList
        attempts={run.attempts}
        status={run.status}
        title="Attempt history"
        inspection={inspect ? run : undefined}
        latestCheckpoint={saved?.number}
      />
    </>
  );
}

export function HookHistory({
  run,
  inspect = false,
}: {
  run: RecentRun;
  inspect?: boolean;
}) {
  if (!run.hookState) return null;
  const latest = run.hookAttempts.at(-1);
  const title =
    run.status === "cancelled" ? "Cancellation hook" : "Failure hook";
  return (
    <>
      <span>
        {title} · {runLabels[run.hookState]}
      </span>
      {(!inspect || run.hookHold !== "compatibility") && (
        <HoldNotice run={run} />
      )}
      {latest?.decision === "off" && <span>Hook retries off</span>}
      {latest?.decision === "exhausted" && <span>Hook retries exhausted</span>}
      {run.hookState === "queued" && !run.hookHold && latest?.retryAt && (
        <span>
          Eligible from <AttemptTime value={latest.retryAt} />
        </span>
      )}
      <AttemptList
        attempts={run.hookAttempts}
        status={run.hookState}
        title="Hook history"
      />
    </>
  );
}

function AttemptList({
  attempts,
  status,
  title,
  inspection,
  latestCheckpoint,
}: {
  attempts: RecentRun["attempts"];
  status: RecentRun["status"];
  title: string;
  inspection?: RecentRun;
  latestCheckpoint?: number;
}) {
  const trpc = useTRPC();
  const [before, setBefore] = useState<number>();
  const page = useQuery(
    trpc.project.earlierTaskAttempts.queryOptions(
      inspection && before ? { runId: inspection.id, before } : skipToken,
      { retry: false, gcTime: 0 },
    ),
  );
  const visible = before ? (page.isSuccess ? page.data : []) : attempts;
  const first = visible[0]?.number;
  const latest = attempts.at(-1);
  if (!latest) return null;
  return (
    <details>
      <summary className="cursor-pointer font-medium">
        <span>{title}</span>
        <span className="ml-1 text-muted-foreground">
          {before && first
            ? `${first}–${before - 1} of ${latest.number}`
            : latest.number > attempts.length
              ? `Last ${attempts.length} of ${latest.number}`
              : latest.number}
        </span>
      </summary>
      {inspection && (
        <div className="mt-2 flex flex-wrap gap-2">
          {first && first > 1 && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setBefore(first)}
            >
              Earlier attempts
            </Button>
          )}
          {before && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setBefore(undefined)}
            >
              Latest attempts
            </Button>
          )}
          {before && !page.isSuccess && (
            <span>{page.isError ? "History unavailable." : "Loading…"}</span>
          )}
        </div>
      )}
      <ol className="mt-2 grid gap-2 border-l pl-3">
        {visible.map((attempt) => (
          <li key={attempt.number} className="grid gap-0.5">
            <span>
              Attempt {attempt.number} ·{" "}
              {attempt.decision === "cancelled"
                ? runLabels.cancelled
                : attempt.outcome === "interrupted"
                  ? "Interrupted"
                  : runLabels[attempt.outcome ?? status]}
            </span>
            <span className="text-muted-foreground">
              Started <AttemptTime value={attempt.startedAt} />
            </span>
            {attempt.finishedAt && (
              <span className="text-muted-foreground">
                Cleanup complete · Hardware released{" "}
                <AttemptTime value={attempt.finishedAt} />
              </span>
            )}
            {attempt.retryAt && (
              <span>
                Retry scheduled for <AttemptTime value={attempt.retryAt} />
              </span>
            )}
            {inspection &&
              !inspection.expired &&
              attempt.outcome === "checkpointed" &&
              attempt.number !== latestCheckpoint && (
                <TaskData id={inspection.id} checkpoint={attempt.number} />
              )}
          </li>
        ))}
      </ol>
    </details>
  );
}

type TaskDataTarget = { id: string; checkpoint?: number };

export function TaskData({ id, checkpoint }: TaskDataTarget) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="min-w-0"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        {checkpoint ? "Checkpoint" : "Result"}
      </summary>
      {open && <TaskValue id={id} checkpoint={checkpoint} />}
    </details>
  );
}

function TaskValue({ id, checkpoint }: TaskDataTarget) {
  const trpc = useTRPC();
  const options = { gcTime: 0, retry: false };
  const label = checkpoint ? "Checkpoint" : "Result";
  const result = useQuery(
    checkpoint
      ? trpc.project.taskCheckpoint.queryOptions(
          { runId: id, number: checkpoint },
          options,
        )
      : trpc.project.taskResult.queryOptions(id, options),
  );
  return (
    <pre
      role="region"
      aria-label={checkpoint ? "Task checkpoint" : "Task result"}
      className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2 font-mono"
    >
      {result.isPending || result.isFetching
        ? "Loading…"
        : result.isSuccess
          ? result.data
          : result.error.data?.code === "TOO_MANY_REQUESTS"
            ? result.error.message
            : `${label} unavailable`}
    </pre>
  );
}

function BackendKey({
  target,
  consumer,
  refresh,
}: {
  target: NonNullable<Registration["target"]>;
  consumer: Consumer;
  refresh: () => Promise<unknown>;
}) {
  const [pending, setPending] = useState(false);
  const [token, setToken] = useState("");
  const [message, setMessage] = useState("");

  async function issue() {
    setPending(true);
    setMessage("");
    try {
      const response = await fetch("/api/jobs/credentials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...target, consumerId: consumer.id }),
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      setToken(result.token);
    } catch {
      setMessage(
        "Couldn’t confirm the key. Remove access and grant it again to start over.",
      );
    } finally {
      setPending(false);
      await refresh();
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(token);
      setMessage("Copied");
    } catch {
      setMessage("Couldn’t copy the key. Allow clipboard access and retry.");
    }
  }

  return (
    <div className="grid min-w-0 gap-1 text-xs text-muted-foreground">
      {token ? (
        <>
          <p>
            Save as NMT_JOBS_TOKEN on your server. You can only copy it now.
          </p>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={copy}>
              Copy key
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setToken("");
                setMessage("");
              }}
            >
              Done
            </Button>
          </div>
        </>
      ) : consumer.keyExpiresAt ? (
        <p>
          Key expires {consumer.keyExpiresAt.toLocaleDateString()}. Removing
          access revokes it.
        </p>
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          className="justify-self-start"
          aria-label={`Issue key for ${consumer.name}`}
          onClick={issue}
        >
          Issue 30-day key
        </Button>
      )}
      {message && <p aria-live="polite">{message}</p>}
    </div>
  );
}

function distinguishConsumer(consumer: Consumer, consumers: Consumer[]) {
  const matches = consumers.filter(
    (other) => other.name.toLowerCase() === consumer.name.toLowerCase(),
  );
  if (matches.length < 2) return;
  const type = consumer.kind === "backend" ? "Backend" : "Job service";
  const sameKind = matches.some(
    (other) => other.id !== consumer.id && other.kind === consumer.kind,
  );
  return sameKind ? `${type} · ${consumer.id}` : type;
}

function label(size: ServiceHardware) {
  const scratch =
    size.storageBytes >= 1_000_000_000
      ? size.storageBytes / 1_000_000_000 + " GB"
      : size.storageBytes / 1_000_000 + " MB";
  return `${sizeLabel(size)} · ${scratch} scratch`;
}

export function JobTasks({
  registration,
  enabled,
  recentRuns: latestRuns,
  schedules,
  refresh,
}: {
  registration: Registration;
  enabled: boolean;
  recentRuns: inferRouterOutputs<AppRouter>["project"]["releaseStatus"]["recentRuns"];
  schedules: Schedules | null;
  refresh: () => Promise<unknown>;
}) {
  const trpc = useTRPC();
  const [before, setBefore] = useState("");
  const older = useQuery(
    trpc.project.olderTaskRuns.queryOptions(before, {
      enabled: !!before,
      retry: false,
      gcTime: 0,
      refetchInterval: before ? 2000 : false,
    }),
  );
  const recentRuns = before ? (older.isSuccess ? older.data : []) : latestRuns;
  const last = recentRuns.at(-1);
  const change = useMutation(
    trpc.project.changeTaskSettings.mutationOptions({
      onSettled: async () => {
        await refresh();
      },
    }),
  );
  const {
    tasks,
    maxPayloadBytes,
    maxResultBytes,
    maxCheckpointBytes,
    target,
    consumers,
    choices,
  } = registration;
  const revokeOnly = target && registration.revokeOnly;
  return (
    <section
      aria-label="Registered tasks"
      className="grid min-w-0 gap-3 border-t pt-3 wrap-anywhere"
    >
      <h3 className="font-medium">
        {tasks.length} {tasks.length === 1 ? "task" : "tasks"} in version{" "}
        {registration.version}
      </h3>
      {tasks.map((task) => {
        const selected = choices.findIndex(
          (choice) =>
            choice.profileId === task.hardware.profileId &&
            choice.storageBytes === task.hardware.storageBytes &&
            choice.catalogVersion === task.hardware.catalogVersion,
        );
        return (
          <div key={task.id} className="grid min-w-0 gap-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="min-w-0 font-medium">{task.id}</span>
              <span className="text-xs text-muted-foreground">
                {task.timeoutSeconds} seconds ·{" "}
                {retryLabel(
                  task.retries ? task.retries.maxAdditionalAttempts : 0,
                )}
              </span>
            </div>
            {task.onFailure && (
              <span className="text-xs text-muted-foreground">
                Failure hook ·{" "}
                {retryLabel(task.onFailure.retry?.maxAdditionalAttempts ?? 0)}
              </span>
            )}
            {task.onCancel && (
              <span className="text-xs text-muted-foreground">
                Cancellation hook ·{" "}
                {retryLabel(task.onCancel.retry?.maxAdditionalAttempts ?? 0)}
              </span>
            )}
            {target &&
            !revokeOnly &&
            (choices.length > 1 || selected === -1) ? (
              <select
                className={selectStyle}
                aria-label={`Hardware for ${task.id}`}
                value={selected}
                disabled={change.isPending || !choices.length}
                onChange={(event) => {
                  const choice = choices[Number(event.target.value)];
                  if (!choice) return;
                  const { profileId, catalogVersion, storageBytes } = choice;
                  change.mutate({
                    ...target,
                    taskId: task.id,
                    profileId,
                    catalogVersion,
                    storageBytes,
                  });
                }}
              >
                {selected === -1 && (
                  <option disabled value={-1}>
                    Saved size unavailable · {label(task.hardware)}
                  </option>
                )}
                {choices.map((choice, index) => (
                  <option key={index} value={index}>
                    {label(choice)}
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-muted-foreground">
                {label(task.hardware)}
              </span>
            )}
            {target && enabled && (
              <SubmitTask
                key={registration.scope}
                taskId={task.id}
                target={target}
                refresh={refresh}
                schedule={schedules?.enabled ? schedules : null}
              />
            )}
          </div>
        );
      })}
      {schedules && schedules.items.length > 0 && (
        <ScheduleList schedules={schedules} refresh={refresh} />
      )}
      {(latestRuns.length > 0 || before) && (
        <div className="grid min-w-0 gap-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-medium">
              {before ? "Older runs" : "Recent runs"}
            </h4>
            {before && (
              <Button size="sm" variant="ghost" onClick={() => setBefore("")}>
                Latest runs
              </Button>
            )}
          </div>
          {before && !recentRuns.length && (
            <span className="text-xs text-muted-foreground">
              {older.isError
                ? "Runs unavailable."
                : older.isPending
                  ? "Loading…"
                  : "No older runs."}
            </span>
          )}
          <ol aria-label="Recent runs" className="grid min-w-0 gap-2 text-xs">
            {recentRuns.map((run) => (
              <li key={run.id} className="grid min-w-0 gap-1 break-words">
                <span>
                  {run.taskId} · {runLabel(run)} · Version {run.version}
                </span>
                {run.retryHold && <HoldNotice run={run} />}
                {run.accessRevoked && (
                  <span className="text-muted-foreground">
                    Task access revoked
                    {run.retryingCleanup && " · Retrying cleanup"}
                  </span>
                )}
                <code className="break-all">{run.id}</code>
                <Link
                  href={`/projects/runs/${run.id}`}
                  prefetch={false}
                  className="justify-self-start py-1 font-medium text-primary hover:underline"
                >
                  View run
                </Link>
                {run.canCancel && (
                  <CancelRun
                    runId={run.id}
                    refresh={before ? older.refetch : refresh}
                  />
                )}
                {run.scheduledFor && (
                  <span className="text-muted-foreground">
                    Scheduled for <ScheduleTime value={run.scheduledFor} />
                  </span>
                )}
                <AttemptHistory run={run} />
                <HookHistory run={run} />
                {run.status === "succeeded" && !run.expired && (
                  <TaskData id={run.id} />
                )}
                {run.state !== "terminal" && (
                  <span className="text-muted-foreground">
                    Deadline {run.deadline.toLocaleString()}
                  </span>
                )}
                {run.expired ? (
                  <span>
                    {run.status === "succeeded"
                      ? "Input and result expired"
                      : "Input expired"}
                  </span>
                ) : (
                  run.expiresAt && (
                    <span>
                      {run.status === "succeeded"
                        ? "Input and result expire"
                        : "Input expires"}{" "}
                      {run.expiresAt}
                    </span>
                  )
                )}
              </li>
            ))}
          </ol>
          {last && recentRuns.length === 5 && (
            <Button
              size="sm"
              variant="ghost"
              className="justify-self-start"
              onClick={() => setBefore(last.id)}
            >
              Older runs
            </Button>
          )}
        </div>
      )}
      {(target || consumers.length > 0) && (
        <fieldset
          disabled={!target || change.isPending}
          className="grid min-w-0 gap-1"
        >
          <legend className="mb-1 font-medium">Allow calls from</legend>
          {!consumers.length && (
            <p className="text-muted-foreground">
              No other backend or job service in this project.
            </p>
          )}
          {consumers.map((consumer) => {
            const detail = distinguishConsumer(consumer, consumers);
            return (
              <div key={consumer.id}>
                <label className="flex min-h-9 min-w-0 cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4 shrink-0 accent-primary"
                    checked={consumer.enabled}
                    disabled={!!revokeOnly && !consumer.enabled}
                    onChange={(event) =>
                      target &&
                      change.mutate({
                        ...target,
                        consumerId: consumer.id,
                        enabled: event.target.checked,
                      })
                    }
                  />
                  <span className="min-w-0">
                    {consumer.name}
                    {detail && (
                      <span className="text-xs text-muted-foreground">
                        {" "}
                        {detail}
                      </span>
                    )}
                  </span>
                </label>
                {target &&
                  enabled &&
                  !revokeOnly &&
                  consumer.enabled &&
                  consumer.kind === "backend" && (
                    <BackendKey
                      target={target}
                      consumer={consumer}
                      refresh={refresh}
                    />
                  )}
              </div>
            );
          })}
          {change.isError && <p role="alert">{change.error.message}</p>}
        </fieldset>
      )}
      {revokeOnly ? (
        <p className="text-muted-foreground">
          You can remove access now. Publish the new version to grant access or
          change hardware.
        </p>
      ) : (
        !target && (
          <p className="text-muted-foreground">
            Build the current source to edit task settings.
          </p>
        )
      )}
      <details className="min-w-0 text-xs text-muted-foreground">
        <summary className="cursor-pointer">Source and limits</summary>
        <div className="mt-2 grid gap-2">
          <p>
            {registration.repository} · {registration.branch} ·{" "}
            {registration.rootDirectory || "/"} ·{" "}
            <code>{registration.commit}</code>
          </p>
          <span>
            Release ID <code>{registration.releaseId}</code>
          </span>
          <span>
            Source archive <code>{registration.archive}</code>
          </span>
          <span>
            Image <code>{registration.image}</code>
          </span>
          <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-1">
            {tasks.map((task) => (
              <div key={task.id} className="col-span-2 grid grid-cols-subgrid">
                <dt>{task.id}</dt>
                <dd>
                  <code>
                    {task.module}#{task.exportName}
                  </code>
                </dd>
              </div>
            ))}
          </dl>
          <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 tabular-nums">
            <dt>JSON input</dt>
            <dd>{maxPayloadBytes.toLocaleString("en-US")} bytes</dd>
            <dt>Result</dt>
            <dd>{maxResultBytes.toLocaleString("en-US")} bytes</dd>
            <dt>Checkpoint</dt>
            <dd>{maxCheckpointBytes.toLocaleString("en-US")} bytes</dd>
          </dl>
        </div>
      </details>
    </section>
  );
}
