"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useTRPC } from "@/trpc/client";
import { PostgresDisks } from "./postgres-disks";

type Production = { projectId: number; environmentId: string };
type Service = { id: string; name: string };
type Retired = Service & {
  kind: string;
  pending: number;
  credentialsPending: boolean;
};

function useRetirement() {
  const trpc = useTRPC();
  const client = useQueryClient();
  return useMutation(
    trpc.project.retireService.mutationOptions({
      // A lost response can follow either commit. Read the saved outcome.
      onSettled: () =>
        Promise.all([
          client.invalidateQueries({ queryKey: trpc.project.list.queryKey() }),
          client.invalidateQueries({
            queryKey: trpc.project.retired.queryKey(),
          }),
        ]),
    }),
  );
}

export function RetireService({
  production,
  service,
}: {
  production: Production;
  service: Service;
}) {
  const [open, setOpen] = useState(false);
  const retire = useRetirement();
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="text-muted-foreground hover:text-destructive"
        aria-label={`Retire ${service.name}`}
        disabled={retire.isPending}
        onClick={() => setOpen(true)}
      >
        Retire
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Retire ${service.name}?`}
        description="This permanently retires this service, cancels its releases and revokes access to its routes and secrets. Stored data is kept and still counts toward your limit. Other services stay in place."
        confirmLabel="Retire service"
        pending={retire.isPending}
        onConfirm={() =>
          retire.mutate(
            { ...production, serviceId: service.id },
            { onSettled: () => setOpen(false) },
          )
        }
      />
      {retire.isError && (
        <p role="alert" className="basis-full text-sm text-destructive">
          Couldn’t confirm retirement. Check the service and try again.
        </p>
      )}
    </>
  );
}

function PendingCleanup({
  production,
  service,
}: {
  production: Production;
  service: Retired;
}) {
  const retry = useRetirement();
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3 text-sm">
      <div className="min-w-0 flex-1 basis-44 wrap-anywhere">
        <p className="font-medium">{service.name} · Retiring</p>
        <p role="status" className="text-muted-foreground">
          Access revoked.{" "}
          {(!service.credentialsPending || service.pending > 1) &&
            "Stop unconfirmed. Hardware remains held. "}
          {service.credentialsPending &&
            "Secret revocation needs confirmation."}
          {retry.data?.pending
            ? " Contact support if cleanup stays pending."
            : null}
        </p>
      </div>
      <Button
        size="sm"
        variant="outline"
        aria-label={`Retry cleanup for ${service.name}`}
        disabled={retry.isPending}
        onClick={() => retry.mutate({ ...production, serviceId: service.id })}
      >
        {retry.isPending ? "Checking…" : "Retry cleanup"}
      </Button>
      {retry.isError && (
        <p role="alert" className="basis-full text-destructive">
          Couldn’t check cleanup. Try again later.
        </p>
      )}
    </div>
  );
}

export function ServiceRetirements({
  production,
  services,
}: {
  production: Production;
  services: Retired[];
}) {
  const complete = services.filter((service) => !service.pending);
  return (
    <>
      {services
        .filter((service) => service.pending)
        .map((service) => (
          <PendingCleanup
            key={service.id}
            production={production}
            service={service}
          />
        ))}
      {complete.length > 0 && (
        <details className="pt-2 text-sm text-muted-foreground">
          <summary className="cursor-pointer">
            Retired services ({complete.length})
          </summary>
          <ul className="mt-2 space-y-1">
            {complete.map((service) => (
              <li
                key={service.id}
                className="flex flex-wrap justify-between gap-2"
              >
                <span className="min-w-0 wrap-anywhere text-foreground">
                  {service.name}
                </span>
                <span>Cleanup complete</span>
                {service.kind === "database" && (
                  <PostgresDisks
                    {...production}
                    serviceId={service.id}
                    retired
                  />
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
