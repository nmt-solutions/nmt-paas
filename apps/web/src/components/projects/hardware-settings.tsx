"use client";

import { FormLoading } from "@/components/console-loading";

import { useMutation, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@/trpc/routers/_app";
import Link from "next/link";
import { useState } from "react";
import type { ProjectServices, ServiceHardware } from "@repo/database/schema";
import { capacity, sizeLabel } from "@/lib/hardware";
import { useTRPC } from "@/trpc/client";
import { Button } from "@/components/ui/button";
import { CapacityNotice } from "./capacity-notice";
import { PostgresSettings } from "./postgres-settings";
import { PostgresDisks, stopReasons } from "./postgres-disks";
import activation from "@/config/activation.json";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

type HardwareProps = {
  projectId: number;
  service: Pick<typeof ProjectServices.$inferSelect, "id" | "name" | "kind">;
};

export const selectStyle =
  "h-11 w-full min-w-0 rounded-lg border border-input bg-card px-3 text-base md:text-sm";

export { sizeLabel };

type StartStatus = inferRouterOutputs<AppRouter>["project"]["startStatus"];

export function reservationStatus(start: NonNullable<StartStatus>) {
  if (start.exhausted) return "Compute allowance exhausted";
  if (start.state === "reserved") return "Hardware reserved";
  if (start.reason === "allowance") return "Waiting for compute allowance";
  if (start.reason === "storage") return "Waiting for persistent storage";
  if (start.reason === "account") return "Waiting for account capacity";
  return "Waiting for capacity";
}

export function HardwareSettings({ projectId, service }: HardwareProps) {
  const [open, setOpen] = useState(false);
  const [hook, setHook] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(show) => {
        setOpen(show);
        setHook(false);
      }}
    >
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant={service.kind === "database" ? "secondary" : "ghost"}
          aria-label={`Hardware for ${service.name}`}
        >
          Hardware
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] overflow-y-auto p-5 sm:p-6">
        <DialogHeader>
          <DialogTitle className="wrap-anywhere text-xl font-semibold">
            {service.name} hardware
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Production · Shared account compute
          </DialogDescription>
        </DialogHeader>
        {service.kind === "job" && (
          <label className="grid min-w-0 gap-1 text-sm">
            Workload
            <select
              className={selectStyle}
              value={hook ? "hook" : "task"}
              onChange={(event) => setHook(event.target.value === "hook")}
            >
              <option value="task">Task</option>
              <option value="hook">Customer hook</option>
            </select>
          </label>
        )}
        <HardwareForm
          key={hook ? "hook" : "service"}
          hook={hook}
          projectId={projectId}
          service={service}
          onClose={() => setOpen(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function HardwareForm({
  projectId,
  service,
  hook,
  onClose,
}: HardwareProps & { hook: boolean; onClose: () => void }) {
  const trpc = useTRPC();
  const target = { projectId, serviceId: service.id, hook };
  const { data, isError, isPending } = useQuery(
    trpc.project.hardware.queryOptions(target, {
      retry: false,
      staleTime: 0,
      gcTime: 0,
    }),
  );
  const save = useMutation(
    trpc.project.saveHardware.mutationOptions({ onSuccess: onClose }),
  );
  const current = useQuery(
    trpc.project.startStatus.queryOptions(target, {
      enabled: !!data?.selection,
      retry: false,
      staleTime: 0,
      gcTime: 0,
      refetchInterval: (query) => {
        // The same owner can release or cancel a request in another tab.
        const state = query.state.data?.state;
        const held = state === "reserved" || state === "recovery";
        return activation.publicWorkloads || held || state === "waiting"
          ? 2500
          : false;
      },
    }),
  );
  const [profileId, setProfileId] = useState<string>();
  const [storageBytes, setStorageBytes] = useState<number>();

  if (isPending) {
    return <FormLoading label="Loading sizes…" />;
  }
  if (isError) {
    return (
      <p role="alert" className="text-sm">
        Hardware settings are unavailable.
      </p>
    );
  }

  const start = current.data;
  const { choices } = data;
  const selection = start?.savedDatabaseSize ?? data.selection;
  const active = start?.state === "reserved" || start?.state === "waiting";
  const sleeping =
    start?.execution?.postgresStopReason === "idle" &&
    start.execution.state === "stopped";
  const editing =
    (profileId !== undefined && profileId !== selection?.profileId) ||
    (storageBytes !== undefined && storageBytes !== selection?.storageBytes);
  const available =
    selection &&
    choices.some(
      (item) =>
        item.catalogVersion === selection.catalogVersion &&
        item.profileId === selection.profileId &&
        item.storageBytes === selection.storageBytes,
    );
  const saved = selection && (
    <>
      <p className="text-xs leading-5 text-muted-foreground">
        Saved size · {sizeLabel(selection)}
        <span className="whitespace-nowrap">
          {" · "}
          {capacity(selection.storageBytes)}{" "}
          {service.kind === "job" ? "temporary" : "data"}
        </span>
      </p>
      {data.pausedOn && (
        <p className="text-sm">
          Paused · Size unavailable on {data.pausedOn}. Choose a compatible size
          or renew to keep this size. Data retained.
        </p>
      )}
      {current.isError ? (
        <p role="alert">Start status unavailable.</p>
      ) : start?.isRelease && (active || start.state === "recovery") ? (
        <p role="status">
          Hardware held for a release. Open Release for details.
        </p>
      ) : start?.state === "recovery" && !start.execution ? (
        <p role="status">Recovery required · Hardware held</p>
      ) : (
        current.isSuccess &&
        (active ||
          sleeping ||
          start?.retainedDatabase ||
          start?.state === "recovery" ||
          (activation.publicWorkloads && available && !editing)) && (
          <StartControls
            canRequest={activation.publicWorkloads && !!available && !editing}
            database={service.kind === "database"}
            allowCheck={
              service.kind !== "database" && activation.publicWorkloads
            }
            target={target}
            selection={selection}
            start={current.data?.isRelease ? null : current.data}
            refresh={async () => {
              await current.refetch();
            }}
          />
        )
      )}
    </>
  );
  if (active || sleeping || start?.state === "recovery") return saved;
  if (!choices.length) {
    return (
      <>
        {saved}
        <p className="text-sm">
          {data.pausedOn
            ? "No verified size fits this disk."
            : "No verified sizes available."}
        </p>
      </>
    );
  }

  const profiles = new Map(choices.map((item) => [item.profileId, item]));
  const unavailable = selection && !available;
  // Never substitute a smaller volume when a saved choice loses eligibility.
  const initialProfile = unavailable
    ? ""
    : (selection?.profileId ?? choices[0]?.profileId);
  const profile =
    profileId && !profiles.has(profileId) ? "" : (profileId ?? initialProfile);
  const storage = choices.filter((item) => item.profileId === profile);
  const requestedBytes = storageBytes ?? selection?.storageBytes;
  const selected =
    requestedBytes === undefined
      ? storage[0]
      : storage.find((item) => item.storageBytes === requestedBytes);

  return (
    <form
      className="grid min-w-0 gap-4 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (selected) {
          save.mutate({
            ...target,
            catalogVersion: selected.catalogVersion,
            profileId: selected.profileId,
            storageBytes: selected.storageBytes,
          });
        }
      }}
    >
      {saved ?? <p className="text-muted-foreground">No size saved yet.</p>}
      {data.catalogOnly && <CapacityNotice />}
      {unavailable && !data.pausedOn && (
        <p role="status">Your saved size is no longer available.</p>
      )}
      <label className="grid min-w-0 gap-1">
        CPU and memory
        <select
          className={selectStyle}
          value={profile}
          onChange={(event) => setProfileId(event.target.value)}
        >
          {!profile && (
            <option value="" disabled>
              Choose size
            </option>
          )}
          {Array.from(profiles.values(), (item) => (
            <option key={item.profileId} value={item.profileId}>
              {sizeLabel(item)}
            </option>
          ))}
        </select>
      </label>
      <label className="grid min-w-0 gap-1">
        {service.kind === "job" ? "Temporary storage" : "Persistent data"}
        <select
          className={selectStyle}
          disabled={!storage.length}
          value={selected?.storageBytes ?? ""}
          onChange={(event) => setStorageBytes(Number(event.target.value))}
        >
          {!selected && (
            <option value="" disabled>
              {storage.length ? "Choose storage" : "Choose a size first"}
            </option>
          )}
          {storage.map((item) => (
            <option key={item.storageBytes} value={item.storageBytes}>
              {capacity(item.storageBytes)}
            </option>
          ))}
        </select>
      </label>
      {save.isError && (
        <p role="alert" className="text-destructive">
          {save.error.message}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          Saving won’t start work.
        </p>
        <Button disabled={!selected || save.isPending}>
          {save.isPending ? "Saving…" : "Save hardware"}
        </Button>
      </div>
    </form>
  );
}

const restoreMessages = {
  capturing: "Backing up committed data…",
  checking: "Checking restore point…",
  fencing: "Waiting for the database to stop…",
  starting: "Verifying restored database…",
  capacity:
    "Restore paused. Check available storage and compute, then try again.",
  key: "Restore failed. Recovery key unavailable.",
  unlogged: "Restore failed. Check unlogged data.",
  unavailable: "Restore failed. Check backup access and try again.",
  interrupted: "Restore interrupted. The original data is retained.",
};

const upgradeMessages = {
  checking: "Checking the upgrade and recovery copy…",
  capturing: "Connections paused. Backing up committed data…",
  fencing: "Waiting for the previous engine to stop…",
  starting: "Verifying the new engine…",
  capacity: "Upgrade paused. Check storage and compute, then try again.",
  key: "Upgrade failed. Recovery key unavailable.",
  unlogged:
    "Upgrade failed. Convert unlogged tables and sequences to logged storage.",
  unavailable: "Upgrade failed. Check backup access and compatibility.",
  interrupted: "Upgrade interrupted. Start the original database to reconnect.",
};

function StartControls({
  canRequest,
  database,
  allowCheck,
  target,
  selection,
  start,
  refresh,
}: {
  canRequest: boolean;
  database: boolean;
  allowCheck: boolean;
  target: { projectId: number; serviceId: string; hook: boolean };
  selection: ServiceHardware;
  start: StartStatus;
  refresh: () => Promise<void>;
}) {
  const trpc = useTRPC();
  const request = useMutation(
    trpc.project.requestStart.mutationOptions({ onSettled: refresh }),
  );
  const cancel = useMutation(
    trpc.project.cancelStart.mutationOptions({ onSettled: refresh }),
  );
  const check = useMutation(
    trpc.project.checkExecution.mutationOptions({ onSettled: refresh }),
  );
  const busy = request.isPending || cancel.isPending || check.isPending;
  const error = request.error ?? cancel.error ?? check.error;
  const execution = start?.execution;
  const restore = execution?.restore;
  const held = start?.state === "recovery";
  const sleeping =
    execution?.postgresStopReason === "idle" && execution.state === "stopped";
  function act(action: "start" | "inspect" | "stop") {
    if (start) check.mutate({ ...target, requestId: start.requestId, action });
  }
  const active = start?.state === "reserved" || start?.state === "waiting";

  return (
    <div className="grid gap-2 border-b pb-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {held && execution?.state === "unavailable" ? (
          <p role="status">
            {execution.nodeStatus ?? "Node unavailable"} · Hardware held
            {database && (
              <span className="block text-muted-foreground">
                Connections paused. Data stays on this node.
              </span>
            )}
          </p>
        ) : held && execution ? (
          <>
            <p role="status">
              {execution.resizing && execution.confirming
                ? `Changing to ${execution.resizing / 1000} CU…`
                : execution.state === "running"
                  ? database
                    ? `PostgreSQL ${execution.postgres} running`
                    : "VM running · Check only"
                  : database && execution.confirming
                    ? "Waiting for the database…"
                    : "Recovery required · Hardware held"}
              {execution.resizing && !execution.confirming && (
                <span className="block text-xs text-muted-foreground">
                  {execution.replacing ? "Changing to" : "Awaiting stop before"}{" "}
                  {execution.resizing / 1000} CU
                </span>
              )}
            </p>
            <div className="flex gap-2">
              {(!database ||
                (execution.state !== "running" && !execution.confirming)) && (
                <Button
                  size="sm"
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => act("inspect")}
                >
                  Inspect
                </Button>
              )}
              <Button
                size="sm"
                type="button"
                disabled={busy}
                onClick={() => act("stop")}
              >
                {database ? "Stop database" : "Stop VM"}
              </Button>
            </div>
          </>
        ) : sleeping ? (
          <>
            <p role="status">
              Suspended after inactivity ·{" "}
              {start?.exhausted
                ? "Compute allowance exhausted"
                : "Reconnect to wake"}
            </p>
            <Button
              size="sm"
              variant="outline"
              type="button"
              disabled={busy}
              onClick={() => act("stop")}
            >
              Stop database
            </Button>
          </>
        ) : active ? (
          <>
            <div>
              <p role="status">{reservationStatus(start)} · Not running</p>
              {start.state === "waiting" && start.reason === "host" && (
                <CapacityNotice queued />
              )}
              {start.state === "waiting" && (
                <p className="text-xs text-muted-foreground">
                  {start.reason === "host" && (
                    <>
                      {start.capacityPlanned
                        ? "Additional capacity requested"
                        : "No additional capacity planned"}{" "}
                      ·{" "}
                    </>
                  )}
                  Wait ends{" "}
                  <time dateTime={start.deadline.toISOString()}>
                    {start.deadline.toLocaleTimeString()}
                  </time>
                </p>
              )}
            </div>
            {database &&
              start.canProvisionDatabase &&
              !start.exhausted &&
              start.state === "reserved" && (
                <Button
                  size="sm"
                  type="button"
                  disabled={busy}
                  onClick={() => act("start")}
                >
                  {start.retainedDatabase
                    ? "Start database"
                    : "Provision PostgreSQL"}
                </Button>
              )}
            {allowCheck && start.state === "reserved" && (
              <Button
                size="sm"
                type="button"
                disabled={busy}
                onClick={() => act("start")}
              >
                Start VM check
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                cancel.mutate({ ...target, requestId: start.requestId })
              }
            >
              {start.state === "reserved"
                ? "Release reservation"
                : "Cancel request"}
            </Button>
          </>
        ) : (
          <>
            <p role="status">
              {(start?.exhausted || start?.reason === "allowance") &&
                execution?.postgresStopReason !== "quota" &&
                "Compute allowance exhausted · "}
              {execution?.postgresStopReason === "manual"
                ? "Database stopped manually · "
                : execution?.postgresStopReason === "quota" && !start?.exhausted
                  ? "Stopped after compute ran out · "
                  : execution?.postgresStopReason &&
                    stopReasons[execution.postgresStopReason] + " · "}
              {start?.reason === "size" && "Size unavailable · "}
              {execution?.resizing && "Resize failed · "}
              {start?.state === "expired" && "Wait expired · "}
              {execution?.state === "failed" &&
                (database
                  ? "Database failed · Data retained · "
                  : "VM check failed · Cleaned up · ")}
              {execution?.state === "stopped" && !database && "VM stopped · "}
              {start?.state === "released" &&
                !execution &&
                "Reservation released · "}
              {database && execution?.state === "stopped"
                ? "Data retained"
                : "Not running"}
            </p>
            {start?.state === "released" &&
              execution?.postgresStopReason === "quota" && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => act("stop")}
                >
                  Keep database stopped
                </Button>
              )}
            {canRequest && !start?.exhausted && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  request.mutate({
                    ...target,
                    requestId: crypto.randomUUID(),
                    catalogVersion: selection.catalogVersion,
                    profileId: selection.profileId,
                    storageBytes: selection.storageBytes,
                  })
                }
              >
                Request start
              </Button>
            )}
          </>
        )}
      </div>
      {(start?.exhausted || start?.reason === "allowance") && (
        <Link className="text-primary hover:underline" href="/account">
          View allowance
        </Link>
      )}
      {execution?.upgradeRecovered && (
        <p className="text-xs text-muted-foreground">
          Upgrade interrupted. Original database recovered.
        </p>
      )}
      {restore?.upgrade ? (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {restore.state === "restored"
            ? `Upgraded from ${restore.upgrade.from} to ${restore.upgrade.to}. Reconnect to continue.`
            : upgradeMessages[restore.state]}
        </p>
      ) : (
        restore && (
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {restore.state === "restored"
              ? restore.instant
                ? "Restored to "
                : "Snapshot restored · "
              : restoreMessages[restore.state] + " · "}
            {new Date(restore.instant ?? restore.createdAt).toISOString()}
          </p>
        )
      )}
      {allowCheck && start?.state === "reserved" && (
        <p className="text-xs text-muted-foreground">
          Checks isolation for up to two minutes. Your code and data stay
          untouched.
        </p>
      )}
      {start &&
        execution?.postgres &&
        (sleeping || (held && execution.state === "running")) && (
          <PostgresSettings
            key={execution.executionId}
            refresh={refresh}
            target={{
              projectId: target.projectId,
              serviceId: target.serviceId,
              environmentId: start.environmentId,
              executionId: execution.executionId,
              requestId: start.requestId,
            }}
          />
        )}
      {start?.retainedDatabase && !held && (
        <PostgresDisks
          projectId={target.projectId}
          environmentId={start.environmentId}
          serviceId={target.serviceId}
        />
      )}
      {execution && (
        <details className="min-w-0 text-xs text-muted-foreground">
          <summary className="cursor-pointer">Execution details</summary>
          <dl className="mt-2 grid gap-1">
            <dt>Execution</dt>
            <dd className="break-all font-mono">{execution.executionId}</dd>
            {execution.generation && (
              <>
                <dt>Generation</dt>
                <dd>{execution.generation}</dd>
              </>
            )}
            {execution.heartbeatAt && (
              <>
                <dt>Last heartbeat</dt>
                <dd>{new Date(execution.heartbeatAt).toLocaleString()}</dd>
              </>
            )}
            {execution.bootId && (
              <>
                <dt>Guest boot</dt>
                <dd className="break-all font-mono">{execution.bootId}</dd>
              </>
            )}
            <dt>{database ? "Persistent volume" : "Temporary volume"}</dt>
            <dd className="break-all font-mono">{execution.volumeId}</dd>
            <dt>Time limit</dt>
            <dd>{new Date(execution.expiresAt).toLocaleString()}</dd>
          </dl>
        </details>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error.message}
        </p>
      )}
    </div>
  );
}
