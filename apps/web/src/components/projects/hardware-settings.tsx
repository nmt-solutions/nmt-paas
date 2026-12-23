"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ProjectServices, ServiceHardware } from "@repo/database/schema";
import { useTRPC } from "@/trpc/client";
import { Button } from "@/components/ui/button";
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
  const saved = selection && (
    <p className="text-xs leading-5 text-muted-foreground">
      Saved size · {sizeLabel(selection)}
      <span className="whitespace-nowrap">
        {" · "}
        {capacity(selection.storageBytes)}{" "}
        {service.kind === "job" ? "temporary" : "data"}
      </span>
    </p>
  );
  if (!choices.length) {
    return (
      <>
        {saved}
        <p className="text-sm">No verified sizes available.</p>
      </>
    );
  }

  const profiles = new Map(choices.map((item) => [item.profileId, item]));
  const unavailable =
    selection &&
    !choices.some(
      (item) =>
        item.catalogVersion === selection.catalogVersion &&
        item.profileId === selection.profileId &&
        item.storageBytes === selection.storageBytes,
    );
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
