"use client";

import { FormLoading } from "@/components/console-loading";
import { releasesEnabled } from "@/services/release-policy";
import { DeploymentPause } from "./deployment-pause";
import { CapacityNotice } from "./capacity-notice";

import { useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTRPC } from "@/trpc/client";
import type { ServiceHardware } from "@repo/database/schema";
import { selectStyle, sizeLabel } from "./hardware-settings";
import { JobTasks } from "./job-tasks";
import { apiChangeLabel, JobHistory } from "./job-history";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

const actions = {
  build: ["Check build", "Cancel build"],
  service: ["Check service", "Stop service"],
  replacement: ["Check replacement", "Cancel replacement"],
  rollback: ["Check replacement", "Roll back"],
  previous: ["Check previous version", "Remove previous version"],
};

function ResizeApp({
  target,
  hardware,
  pending,
  submit,
}: {
  target: { projectId: number; serviceId: string };
  hardware: ServiceHardware;
  pending: boolean;
  submit: (size: ServiceHardware) => void;
}) {
  const trpc = useTRPC();
  const [profile, setProfile] = useState("");
  const sizes = useQuery(
    trpc.project.hardware.queryOptions(target, { retry: false, gcTime: 0 }),
  );
  const choices = sizes.data?.choices.filter(
    (size) =>
      size.storageBytes === hardware.storageBytes &&
      size.profileId !== hardware.profileId,
  );
  const selected = choices?.find((size) => size.profileId === profile);
  if (sizes.isError) return <p role="alert">Sizes unavailable.</p>;
  if (!choices) return <p>Checking sizes…</p>;
  if (!choices.length)
    return <p>No other size is available for this plan and volume.</p>;
  return (
    <div className="grid min-w-0 gap-2">
      <label className="grid min-w-0 gap-1">
        New size
        <select
          className={selectStyle}
          value={selected?.profileId ?? ""}
          onChange={(event) => setProfile(event.target.value)}
          disabled={pending}
        >
          <option disabled value="">
            Choose size
          </option>
          {choices.map((size) => (
            <option key={size.profileId} value={size.profileId}>
              {sizeLabel(size)}
            </option>
          ))}
        </select>
      </label>
      <p className="text-muted-foreground">
        This app stops briefly. Its data stays in place.
      </p>
      <Button
        className="justify-self-start"
        disabled={!selected || pending}
        onClick={() => selected && submit(selected)}
      >
        Resize app
      </Button>
    </div>
  );
}

export function ReleaseSettings({
  projectId,
  service,
  editSource,
}: {
  projectId: number;
  service: { id: string; name: string };
  editSource: () => void;
}) {
  const router = useRouter();
  const fromNotice = useSearchParams().get("release") === service.id;
  const [open, setOpen] = useState(fromNotice);
  const [requestId, setRequestId] = useState(() =>
    fromNotice ? crypto.randomUUID() : "",
  );
  const [reviewed, setReviewed] = useState("");
  const [resizing, setResizing] = useState("");
  const cache = useQueryClient();
  const trpc = useTRPC();
  const target = { projectId, serviceId: service.id };
  const status = useQuery(
    trpc.project.releaseStatus.queryOptions(
      { ...target, requestId },
      {
        enabled: open,
        retry: false,
        gcTime: 0,
        staleTime: 0,
        refetchInterval: ({ state: { data } }) => {
          if (!open) return false;
          if (
            data &&
            !data.enabled &&
            !data.busy &&
            !data.controls.length &&
            !data.lifecycle &&
            !data.registration
          )
            return false;
          return 2000;
        },
      },
    ),
  );
  const request = useMutation(
    trpc.project.requestRelease.mutationOptions({
      onMutate: () => {
        setReviewed("");
        return { nextId: crypto.randomUUID() };
      },
      onError: async () => {
        await status.refetch();
      },
    }),
  );
  const control = useMutation(
    trpc.project.controlRelease.mutationOptions({
      onSettled: async () => {
        await status.refetch();
      },
    }),
  );
  const data = status.isError ? null : status.data;
  const api = data?.api;
  const dependency = useMutation(
    trpc.project.changeApiDependency.mutationOptions({
      onSettled: async () => {
        await status.refetch();
      },
    }),
  );
  const lifecycle = useMutation(
    trpc.project.controlService.mutationOptions({
      onSettled: async (_, error, command) => {
        if (command.action === "resize" && error) {
          await cache.invalidateQueries(
            trpc.project.hardware.queryFilter(target),
          );
        }
        await status.refetch();
      },
    }),
  );

  function changeService(action: "start" | "stop" | "restart") {
    if (!data?.lifecycle) {
      return;
    }

    const previous = lifecycle.variables;
    if (
      lifecycle.isError &&
      previous?.action === action &&
      (previous.action !== "start" ||
        (previous.startSize?.profileId ===
          data.lifecycle.target.startSize?.profileId &&
          previous.startSize?.catalogVersion ===
            data.lifecycle.target.startSize?.catalogVersion)) &&
      previous.version === data.lifecycle.target.version &&
      previous.requestId === data.lifecycle.target.requestId
    ) {
      lifecycle.mutate(previous);
      return;
    }

    lifecycle.mutate({
      ...target,
      ...data.lifecycle.target,
      operationId: crypto.randomUUID(),
      action,
    });
  }

  // Both the reply and the first status check can be lost. A later poll
  // can confirm the same submission. Never advance a different dialog.
  const submitted = request.variables;
  const saved = request.data ?? data?.requested;
  if (
    !request.isPending &&
    request.context &&
    submitted?.requestId === requestId &&
    saved?.requestId === requestId &&
    saved.review === submitted.review &&
    saved.decision === submitted.decision
  ) {
    setRequestId(request.context.nextId);
  }

  const stateSummary = data?.lifecycle && (
    <p className="text-muted-foreground">
      Desired {data.lifecycle.desired} · Observed {data.lifecycle.observed}
    </p>
  );
  const settled = data?.lifecycle?.desired === data?.lifecycle?.observed;
  const runningTarget =
    data?.lifecycle?.canRestart && data.enabled && !data.busy && !data.exhausted
      ? data.lifecycle.target
      : null;
  const showSizes = runningTarget && resizing === runningTarget.requestId;
  let commandError = "Couldn’t confirm the request. Check the current status.";
  if (lifecycle.isError && lifecycle.variables.action === "resize") {
    if (lifecycle.error.data?.code === "BAD_REQUEST") {
      commandError = "This size is no longer available.";
    } else if (lifecycle.error.data?.code === "CONFLICT") {
      commandError = lifecycle.error.message;
    }
  }

  const needsReview = !!data?.proposal.warnings.length;
  const warnings = data?.proposal.warnings.filter(
    (warning) => warning !== data.lifecycle?.resumeIssue,
  );
  const disabled =
    request.isPending || (needsReview && reviewed !== data?.proposal.review);
  function apply(buildOnly: boolean) {
    if (!data) return;
    const { proposal } = data;
    request.mutate({
      ...target,
      buildOnly,
      selection: data.selection,
      requestId,
      decision: proposal.decision,
      review:
        buildOnly && proposal.buildOnlyReview
          ? proposal.buildOnlyReview
          : proposal.review,
    });
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (!value && fromNotice)
          router.replace("/projects", { scroll: false });
        if (!value)
          void cache.invalidateQueries(trpc.project.appStatuses.queryFilter());
        if (value) setRequestId(crypto.randomUUID());
        setReviewed("");
        request.reset();
        setResizing("");
        control.reset();
        lifecycle.reset();
      }}
    >
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant={releasesEnabled ? "default" : "outline"}
          aria-label={
            releasesEnabled
              ? `Release ${service.name}`
              : `Release status for ${service.name}`
          }
        >
          {releasesEnabled ? "Release" : "Release status"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] gap-4 overflow-y-auto p-5 text-sm sm:p-6">
        <DialogHeader>
          <DialogTitle className="wrap-anywhere text-xl font-semibold">
            {service.name} release
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            Production
          </DialogDescription>
        </DialogHeader>
        {status.isError && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p role="alert">Release status unavailable.</p>
            <Button
              variant="outline"
              disabled={status.isFetching}
              onClick={() => void status.refetch()}
            >
              {status.isFetching ? "Checking…" : "Try again"}
            </Button>
          </div>
        )}
        {status.isPending && <FormLoading label="Checking release…" />}
        {data && (
          <>
            {!data.enabled && <DeploymentPause saved={!!data.repository} />}
            <p role="status" className="font-medium">
              {data.status}
            </p>
            {data.waitingForHost && <CapacityNotice queued />}
            {data.exhausted && (
              <p className="text-muted-foreground">
                Compute is paused until your allowance resets.{" "}
                <Link className="text-primary hover:underline" href="/account">
                  View allowance
                </Link>
              </p>
            )}
            {data.registration && (
              <p className="-mt-2 text-muted-foreground">
                Current version {data.registration.version} ·{" "}
                <code>{data.registration.commit.slice(0, 8)}</code>
              </p>
            )}
            {data.lifecycle && (
              <div className="grid min-w-0 gap-2">
                {!settled && stateSummary}
                <span className="text-muted-foreground">
                  {sizeLabel(data.lifecycle.hardware)}
                </span>
                {data.lifecycle.pendingSize && (
                  <p>
                    Resize pending · {sizeLabel(data.lifecycle.pendingSize)}
                  </p>
                )}
                {data.lifecycle.resumeIssue && (
                  <p>{data.lifecycle.resumeIssue}</p>
                )}
                {data.lifecycle.resizeFailed &&
                  data.lifecycle.canStart &&
                  !data.exhausted &&
                  data.enabled &&
                  !data.busy && (
                    <p>
                      {data.lifecycle.target.startSize
                        ? "Start service to use the saved size."
                        : "Start service to use the previous size."}{" "}
                      Your data is retained.
                    </p>
                  )}
                <div className="flex flex-wrap gap-2">
                  {data.lifecycle.canStart &&
                    data.hardware &&
                    !data.exhausted &&
                    data.enabled &&
                    !data.busy && (
                      <Button
                        disabled={lifecycle.isPending}
                        onClick={() => changeService("start")}
                      >
                        Start service
                      </Button>
                    )}
                  {data.lifecycle.canStop && (
                    <Button
                      variant="outline"
                      disabled={lifecycle.isPending}
                      onClick={() => changeService("stop")}
                    >
                      {data.lifecycle.cancelResize
                        ? "Cancel resize"
                        : "Stop service"}
                    </Button>
                  )}
                  {runningTarget && (
                    <>
                      <Button
                        variant="outline"
                        disabled={lifecycle.isPending}
                        onClick={() => changeService("restart")}
                      >
                        Restart service
                      </Button>
                      <Button
                        variant="outline"
                        disabled={lifecycle.isPending}
                        aria-expanded={!!showSizes}
                        onClick={() => {
                          lifecycle.reset();
                          setResizing(showSizes ? "" : runningTarget.requestId);
                        }}
                      >
                        Resize
                      </Button>
                    </>
                  )}
                </div>
                {showSizes && (
                  <ResizeApp
                    target={target}
                    hardware={data.lifecycle.hardware}
                    pending={lifecycle.isPending}
                    submit={(size) =>
                      lifecycle.mutate({
                        ...target,
                        ...runningTarget,
                        action: "resize",
                        profileId: size.profileId,
                        catalogVersion: size.catalogVersion,
                        operationId: crypto.randomUUID(),
                      })
                    }
                  />
                )}
                {lifecycle.isError &&
                  lifecycle.variables.operationId !==
                    data.lifecycle.operationId && (
                    <p role="alert">{commandError}</p>
                  )}
                <details className="min-w-0 text-xs text-muted-foreground wrap-anywhere">
                  <summary className="cursor-pointer">Service details</summary>
                  <div className="mt-2 grid gap-1">
                    {settled && stateSummary}
                    {data.lifecycle.operationId && (
                      <span>Operation {data.lifecycle.operationId}</span>
                    )}
                    {data.lifecycle.executionId && (
                      <span>Execution {data.lifecycle.executionId}</span>
                    )}
                    {data.lifecycle.volumeId && (
                      <span>Volume {data.lifecycle.volumeId}</span>
                    )}
                    {data.lifecycle.confirmedAt && (
                      <span>
                        Stop confirmed{" "}
                        {new Date(data.lifecycle.confirmedAt).toLocaleString()}
                      </span>
                    )}
                  </div>
                </details>
              </div>
            )}
            {data.queued && (
              <p className="-mt-2 text-muted-foreground">
                Queued <code>{data.queued.slice(0, 8)}</code>
              </p>
            )}
            {data.proposal.held > 0 && (
              <p className="-mt-2 text-muted-foreground wrap-anywhere">
                {data.proposal.held} job{" "}
                {data.proposal.held === 1 ? "release" : "releases"} on hold
                {data.proposal.apiChange &&
                  ` · ${apiChangeLabel(data.proposal.apiChange)}`}
                {data.proposal.job && ". Review in Release history."}
              </p>
            )}
            {data.provenance?.problem && (
              <p className="-mt-2 text-muted-foreground wrap-anywhere">
                {data.provenance.message}
              </p>
            )}
            {data.stopped &&
              !data.lifecycle?.resizeFailed &&
              data.status !== "Service stopped" && <p>Service stopped</p>}
            {data.checkService && (
              <p role="alert">
                {data.lifecycle?.retryStop &&
                  data.lifecycle.action === "restart" &&
                  "Restart pending. "}
                Hardware remains held until cleanup is confirmed.
              </p>
            )}
            {data.serving && (
              <div className="grid min-w-0 gap-1">
                <span>
                  Serving <code>{data.serving.commit.slice(0, 8)}</code>
                  {data.serving.port && ` · Port ${data.serving.port}`}
                </span>
                {!data.busy && (
                  <p className="text-muted-foreground">
                    The running version stays in place. A replacement takes over
                    only when ready.
                  </p>
                )}
              </div>
            )}
            <div className="grid min-w-0 gap-1 border-t pt-3">
              <span className="wrap-anywhere text-muted-foreground">
                {data.repository} · {data.branch}
                {data.port && ` · Port ${data.port}`}
              </span>
              {(data.proposal.job || !data.enabled) && data.commit ? (
                <details className="min-w-0 text-xs text-muted-foreground">
                  <summary className="cursor-pointer">
                    Selected commit <code>{data.commit.slice(0, 8)}</code>
                  </summary>
                  <code className="wrap-anywhere">{data.commit}</code>
                </details>
              ) : (
                <code className="wrap-anywhere text-xs">{data.commit}</code>
              )}
              <details className="min-w-0 text-xs text-muted-foreground">
                <summary className="cursor-pointer">CLI and SDK</summary>
                <div className="mt-2 grid gap-1 wrap-anywhere">
                  <span>
                    Project <code aria-label="Project ID">{projectId}</code>
                  </span>
                  <span>
                    Service <code aria-label="Service ID">{service.id}</code>
                  </span>
                  {data.registration?.target && (
                    <span>
                      Production{" "}
                      <code aria-label="Environment ID">
                        {data.registration.target.environmentId}
                      </code>
                    </span>
                  )}
                </div>
              </details>
            </div>
            {data.enabled && !data.busy && data.commit && needsReview && (
              <div className="grid gap-2">
                {warnings?.map((warning) => (
                  <p key={warning}>{warning}</p>
                ))}
              </div>
            )}
            {!data.enabled ? (
              <Button
                className="justify-self-start"
                variant="outline"
                onClick={() => {
                  setOpen(false);
                  if (fromNotice)
                    router.replace("/projects", { scroll: false });
                  editSource();
                }}
              >
                Review source
              </Button>
            ) : !data.hardware ? (
              <p>
                {data.lifecycle?.observed === "stopped"
                  ? "Your data is retained. Choose a compatible size in Hardware or renew your plan."
                  : "Choose an available size in Hardware."}
              </p>
            ) : (
              !data.exhausted &&
              !data.busy &&
              data.commit && (
                <>
                  {needsReview && (
                    <label className="flex items-center gap-2 font-medium">
                      <input
                        type="checkbox"
                        disabled={request.isPending}
                        checked={reviewed === data.proposal.review}
                        onChange={(event) =>
                          setReviewed(
                            event.target.checked ? data.proposal.review : "",
                          )
                        }
                      />
                      {data.proposal.decision === "force"
                        ? "Force apply"
                        : "I reviewed this change"}
                    </label>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      disabled={disabled}
                      onClick={() => apply(data.proposal.buildOnly)}
                    >
                      {request.isPending
                        ? "Requesting…"
                        : data.proposal.job
                          ? "Publish job image"
                          : data.serving
                            ? "Build and replace"
                            : "Build and run"}
                    </Button>
                    {data.proposal.buildOnlyReview && (
                      <Button
                        variant="outline"
                        disabled={disabled}
                        onClick={() => apply(true)}
                      >
                        Build only
                      </Button>
                    )}
                  </div>
                </>
              )
            )}
            {request.isError && request.variables.requestId === requestId && (
              <p role="alert">{request.error.message}</p>
            )}
            {data.controls.map(({ check, canStop, ...item }) => (
              <div key={item.requestId} className="flex flex-wrap gap-2">
                {check && (
                  <Button
                    disabled={control.isPending}
                    onClick={() =>
                      control.mutate({ ...target, ...item, action: "inspect" })
                    }
                  >
                    {actions[item.intent][0]}
                  </Button>
                )}
                {canStop && (
                  <Button
                    variant="outline"
                    disabled={control.isPending}
                    onClick={() =>
                      control.mutate({ ...target, ...item, action: "stop" })
                    }
                  >
                    {item.intent === "service" && data.lifecycle?.retryStop
                      ? "Retry stop"
                      : actions[item.intent][1]}
                  </Button>
                )}
              </div>
            ))}
            {control.isError && (
              <p role="alert">
                Couldn’t confirm the request. Check the current status.
              </p>
            )}
            {api && (
              <div className="grid min-w-0 gap-1 border-t pt-3 wrap-anywhere">
                <label className="flex min-h-9 items-center gap-2 font-medium">
                  <input
                    type="checkbox"
                    className="size-4 shrink-0 accent-primary"
                    checked={api.linked}
                    disabled={dependency.isPending}
                    onChange={(event) =>
                      dependency.mutate({
                        ...api.target,
                        linked: event.target.checked,
                      })
                    }
                  />
                  Depends on {api.name}
                  {api.commit && (
                    <code className="text-xs font-normal text-muted-foreground">
                      {api.commit.slice(0, 8)}
                    </code>
                  )}
                </label>
                <p className="text-xs text-muted-foreground">
                  API releases pause future attempts for review. Unlinking keeps
                  existing holds.
                </p>
                {dependency.isError && (
                  <p role="alert">{dependency.error.message}</p>
                )}
              </div>
            )}
            {data.proposal.job && (data.provenance || data.registration) && (
              <JobHistory target={target} refresh={status.refetch} />
            )}
            {data.registration && (
              <JobTasks
                enabled={data.enabled}
                registration={data.registration}
                recentRuns={data.recentRuns}
                schedules={data.schedules}
                refresh={status.refetch}
              />
            )}
            {data.pushes.length > 0 && (
              <details className="min-w-0 border-t pt-3">
                <summary className="cursor-pointer font-medium">
                  Push history
                </summary>
                <ol className="mt-2 grid gap-2 text-xs text-muted-foreground">
                  {data.pushes.map((item) => (
                    <li
                      key={item.requestId}
                      className="flex flex-wrap justify-between gap-2"
                    >
                      <code title={item.commit}>{item.commit.slice(0, 8)}</code>
                      {item.label}
                    </li>
                  ))}
                </ol>
              </details>
            )}
            {data.provenance && (
              <details className="min-w-0 border-t pt-3">
                <summary className="cursor-pointer font-medium">
                  Provenance
                </summary>
                <div className="mt-2 grid gap-1 text-xs text-muted-foreground wrap-anywhere">
                  <span>
                    Release <code>{data.provenance.releaseId}</code>
                  </span>
                  {data.serving &&
                    data.serving.id !== data.provenance.releaseId && (
                      <>
                        <span>
                          Serving release <code>{data.serving.id}</code>
                        </span>
                        <span>
                          Serving image <code>{data.serving.image}</code>
                        </span>
                      </>
                    )}
                  {data.provenance.automatic && <span>Automatic release</span>}
                  {data.provenance.apply?.decision === "apply" && (
                    <span>Applied without warnings</span>
                  )}
                  {data.provenance.apply?.decision === "acknowledge" && (
                    <span>Change acknowledged</span>
                  )}
                  {data.provenance.apply?.decision === "force" && (
                    <span>Force applied</span>
                  )}
                  <span>
                    {data.provenance.repository} · {data.provenance.branch}
                  </span>
                  <code>{data.provenance.commit}</code>
                  {data.provenance.archive && (
                    <span>
                      Source archive <code>{data.provenance.archive}</code>
                    </span>
                  )}
                  {data.provenance.image && (
                    <span>
                      Published image <code>{data.provenance.image}</code>
                    </span>
                  )}
                  {!data.provenance.problem && (
                    <p className="text-foreground">{data.provenance.message}</p>
                  )}
                </div>
              </details>
            )}
            {data.serviceLog.length > 0 && (
              <details className="min-w-0 border-t pt-3">
                <summary className="cursor-pointer font-medium">
                  Service log
                </summary>
                <ol
                  aria-label="Service log"
                  className="mt-2 grid gap-3 rounded-lg bg-muted p-3 font-mono text-xs leading-5 wrap-anywhere"
                >
                  {data.serviceLog.map((entry) => (
                    <li key={entry.requestId}>
                      <time
                        className="block text-muted-foreground"
                        dateTime={entry.createdAt.toISOString()}
                      >
                        {entry.createdAt.toLocaleString()}
                      </time>
                      {entry.commit.slice(0, 8)} · Port {entry.port} ·{" "}
                      {entry.state}
                    </li>
                  ))}
                </ol>
              </details>
            )}
            {data.buildLogExpired && (
              <p className="text-xs text-muted-foreground">
                Build log expired.
              </p>
            )}
            {!!data.log.length && (
              <details className="min-w-0">
                <summary className="cursor-pointer font-medium">
                  Build log
                </summary>
                <pre className="mt-2 rounded-lg bg-muted p-3 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere">
                  {data.log.join("\n")}
                </pre>
              </details>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
