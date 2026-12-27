"use client";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTRPC } from "@/trpc/client";

export const stopReasons = {
  idle: "Suspended after inactivity",
  manual: "Stopped manually",
  administrative: "Stopped by an administrator",
  lease: "Compute lease expired",
  quota: "Compute allowance exhausted",
  pressure: "Stopped under storage pressure",
  retirement: "Service retired",
  resize: "Stopped for resize",
  restore: "Stopped for recovery",
};

export function PostgresDisks({
  projectId,
  environmentId,
  serviceId,
  retired,
}: {
  projectId: number;
  environmentId: string;
  serviceId: string;
  retired?: boolean;
}) {
  const trpc = useTRPC();
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<{
    volumeId: string;
    revision: string;
  }>();
  const target = { projectId, environmentId, serviceId };
  const disks = useQuery(
    trpc.project.postgresDisks.queryOptions(target, {
      enabled: open,
      gcTime: 0,
      retry: false,
      refetchInterval: (query) =>
        query.state.data?.some((disk) => disk.state === "pending")
          ? 2000
          : false,
    }),
  );
  const remove = useMutation(
    trpc.project.deletePostgresData.mutationOptions({
      onSettled: async () => {
        setConfirmation(undefined);
        await disks.refetch();
      },
    }),
  );
  const submit = (volumeId: string, revision: string) =>
    remove.mutate({
      ...target,
      volumeId,
      revision,
      confirm: "delete-disk-and-backups",
    });

  return (
    <details
      className="min-w-0 basis-full text-xs text-muted-foreground"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer">Retained data</summary>
      {disks.isError ? (
        <p role="alert">Couldn’t check storage.</p>
      ) : disks.isPending ? (
        <p>Checking storage…</p>
      ) : !disks.data.length ? (
        <p>No detached disks.</p>
      ) : (
        disks.data.map(
          ({
            volumeId,
            version,
            storageBytes,
            state,
            backups,
            archiveBytes,
            revision,
          }) => (
            <div
              key={volumeId}
              role="group"
              aria-label={"Disk " + volumeId}
              className="mt-3 grid min-w-0 justify-items-start gap-1.5"
            >
              {state === "deleted" ? (
                <p>Data deleted</p>
              ) : (
                <p>
                  <span>PostgreSQL {version}</span> ·{" "}
                  {storageBytes / 1_000_000_000} GB disk
                </p>
              )}
              <code className="break-all">{volumeId}</code>
              {archiveBytes > 0 && (
                <p>
                  Backups and history · {archiveBytes.toLocaleString()} bytes
                </p>
              )}
              {backups.map((backup) => (
                <p key={backup.id}>
                  {backup.kind === "manual" ? "Snapshot" : "Backup"}{" "}
                  <code className="break-all">{backup.id}</code>
                </p>
              ))}
              {retired &&
                state !== "deleted" &&
                (!revision ? (
                  <p>Deletion unavailable. Check storage and backup status.</p>
                ) : state === "pending" ? (
                  <p role="status">Deleting data…</p>
                ) : state === "retry" ? (
                  <>
                    <p>
                      Deletion incomplete. Unconfirmed storage still counts.
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={remove.isPending}
                      onClick={() => submit(volumeId, revision)}
                    >
                      Retry deletion
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-destructive"
                    onClick={() => setConfirmation({ volumeId, revision })}
                  >
                    Delete data
                  </Button>
                ))}
            </div>
          ),
        )
      )}
      {!retired && (
        <p className="mt-2">
          Storage still counts. To delete data, retire the service first.
        </p>
      )}
      {remove.isError && (
        <p role="alert">
          Couldn’t confirm deletion. Check the disk and try again.
        </p>
      )}
      {confirmation && (
        <ConfirmDialog
          open
          onOpenChange={(show) => {
            if (!show) setConfirmation(undefined);
          }}
          title="Delete this disk and its backups?"
          description={`Disk ${confirmation.volumeId}, its backups, snapshots and recovery history will be permanently deleted. This cannot be undone.`}
          confirmLabel="Permanently delete"
          pending={remove.isPending}
          onConfirm={() => submit(confirmation.volumeId, confirmation.revision)}
        />
      )}
    </details>
  );
}
