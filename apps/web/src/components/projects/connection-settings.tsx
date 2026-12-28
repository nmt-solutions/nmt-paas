"use client";

import { FormLoading } from "@/components/console-loading";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useTRPC } from "@/trpc/client";

export function ConnectionSettings({
  projectId,
  service,
}: {
  projectId: number;
  service: { id: string; name: string };
}) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Connections for ${service.name}`}
        >
          Connections
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] overflow-y-auto p-5 sm:p-6">
        <DialogHeader>
          <DialogTitle className="wrap-anywhere text-xl font-semibold">
            Private connections
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            From {service.name} · Production
          </DialogDescription>
        </DialogHeader>
        <Connections projectId={projectId} serviceId={service.id} />
      </DialogContent>
    </Dialog>
  );
}

function Connections(source: { projectId: number; serviceId: string }) {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.project.privateBindings.queryOptions(source, {
      retry: false,
      gcTime: 0,
      refetchInterval: 2500,
    }),
  );
  const change = useMutation(
    trpc.project.changeBinding.mutationOptions({
      onSettled: async () => {
        await query.refetch();
      },
    }),
  );
  if (query.isPending) {
    return <FormLoading label="Loading connections…" />;
  }
  if (query.isError) {
    return <p role="alert">Connections are unavailable.</p>;
  }
  const { environmentId, targets } = query.data;
  if (!targets.length) {
    return (
      <p className="text-sm">
        No backend or database to connect to in this project.
      </p>
    );
  }

  return (
    <div className="grid gap-3 text-sm">
      {targets.map((target) => (
        <div
          key={target.id}
          className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3"
        >
          <div className="min-w-0 flex-1 basis-32">
            <p className="font-medium wrap-anywhere">{target.name}</p>
            <p className="text-xs text-muted-foreground">
              {target.kind === "database" ? "PostgreSQL" : "Backend"} · Port{" "}
              {target.port}
            </p>
            <p role="status" className="mt-1">
              {target.verifiedAt
                ? "Connection verified"
                : target.enabled
                  ? "Saved · Not verified"
                  : target.version
                    ? "Revoked"
                    : "Blocked"}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={change.isPending}
            aria-label={`${target.enabled ? "Revoke" : "Allow"} ${target.name}`}
            onClick={() =>
              change.mutate({
                ...source,
                environmentId,
                targetId: target.id,
                port: target.port,
                version: target.version,
                enabled: !target.enabled,
              })
            }
          >
            {target.enabled ? "Revoke" : "Allow"}
          </Button>
          {target.verifiedAt && (
            <details className="basis-full border-t pt-2 text-xs text-muted-foreground">
              <summary className="cursor-pointer">
                Last check ·{" "}
                <time dateTime={target.verifiedAt.toISOString()}>
                  {target.verifiedAt.toLocaleString()}
                </time>
              </summary>
              <p className="mt-2">TCP · IPv4 and IPv6 verified</p>
            </details>
          )}
        </div>
      ))}
      {change.isError && (
        <p role="alert">
          {change.error.data?.code === "NOT_FOUND"
            ? "This connection is unavailable in this project."
            : change.error.message}
        </p>
      )}
      <p className="text-xs leading-5 text-muted-foreground">
        Allowing a connection won’t start either service.
      </p>
    </div>
  );
}
