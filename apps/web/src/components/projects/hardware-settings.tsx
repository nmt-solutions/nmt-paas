"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@/trpc/routers/_app";
import Link from "next/link";
import { useState } from "react";
import type { ProjectServices, ServiceHardware } from "@repo/database/schema";
import { useTRPC } from "@/trpc/client";
import { Button } from "@/components/ui/button";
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

const selectStyle =
  "h-11 w-full min-w-0 rounded-lg border border-input bg-card px-3 text-base md:text-sm";

function capacity(bytes: number) {
  if (bytes < 1_000_000_000) {
    return bytes / 1_000_000 + " MB";
  }

  return bytes / 1_000_000_000 + " GB";
}

function sizeLabel(size: ServiceHardware) {
  return `${size.cpuMillicores / 1000} vCPU · ${capacity(size.memoryBytes)} · ${size.milliCu / 1000} CU`;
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
          variant="outline"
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
    return (
      <p role="status" className="text-sm">
        Loading sizes…
      </p>
    );
  }
  if (isError) {
    return (
      <p role="alert" className="text-sm">
        Hardware settings are unavailable.
      </p>
    );
  }

  const { choices, selection } = data;
  const start = current.data;
  const active = start?.state === "reserved" || start?.state === "waiting";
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
      {current.isError ? (
        <p role="alert">Start status unavailable.</p>
      ) : start?.state === "recovery" ? (
        <p role="status">Recovery required · Hardware held</p>
      ) : (
        current.isSuccess &&
        (active || (activation.publicWorkloads && available && !editing)) && (
          <StartControls
            target={target}
            selection={selection}
            start={current.data}
            refresh={async () => {
              await current.refetch();
            }}
          />
        )
      )}
    </>
  );
  if (active || start?.state === "recovery") return saved;
  if (!choices.length) {
    return (
      <>
        {saved}
        <p className="text-sm">No verified sizes available.</p>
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
      {unavailable && (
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

function StartControls({
  target,
  selection,
  start,
  refresh,
}: {
  target: { projectId: number; serviceId: string; hook: boolean };
  selection: ServiceHardware;
  start: inferRouterOutputs<AppRouter>["project"]["startStatus"];
  refresh: () => Promise<void>;
}) {
  const trpc = useTRPC();
  const request = useMutation(
    trpc.project.requestStart.mutationOptions({ onSettled: refresh }),
  );
  const cancel = useMutation(
    trpc.project.cancelStart.mutationOptions({ onSettled: refresh }),
  );
  const busy = request.isPending || cancel.isPending;
  const error = request.error ?? cancel.error;
  const active = start?.state === "reserved" || start?.state === "waiting";

  return (
    <div className="grid gap-2 border-b pb-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {active ? (
          <>
            <div>
              <p role="status">
                {start.state === "reserved"
                  ? "Hardware reserved"
                  : start.reason === "account"
                    ? "Waiting for account capacity"
                    : "Waiting for capacity"}{" "}
                · Not running
              </p>
              {start.state === "waiting" && (
                <p className="text-xs text-muted-foreground">
                  Wait ends{" "}
                  <time dateTime={start.deadline.toISOString()}>
                    {start.deadline.toLocaleTimeString()}
                  </time>
                </p>
              )}
            </div>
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
              {start?.reason === "allowance" &&
                "Compute allowance exhausted · "}
              {start?.reason === "size" && "Size unavailable · "}
              {start?.state === "expired" && "Wait expired · "}
              {start?.state === "released" && "Reservation released · "}
              Not running
            </p>
            {start?.reason === "allowance" && (
              <Link className="text-primary hover:underline" href="/account">
                View allowance
              </Link>
            )}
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
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error.message}
        </p>
      )}
    </div>
  );
}
