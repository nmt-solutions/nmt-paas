"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTRPC } from "@/trpc/client";
import { ServiceFields, type Service } from "./service-fields";

export function AddServices({
  project,
  onClose,
}: {
  project: { id: number; name: string; services: Service[] };
  onClose: () => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Service[]>([]);
  const taken = new Set(project.services.map((service) => service.kind));
  taken.delete("job");
  // A refetch can reveal a singleton saved in another tab. Keep the
  // remaining names for review and let the owner submit them explicitly.
  const services = draft.filter((service) => !taken.has(service.kind));
  const add = useMutation(
    trpc.project.addServices.mutationOptions({
      onSuccess: onClose,
      onSettled: () =>
        queryClient.invalidateQueries({
          queryKey: trpc.project.list.queryKey(),
        }),
    }),
  );

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-xl font-semibold">
            Add to {project.name}
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            One frontend, backend and database per project. Add as many job
            services as you need.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            add.mutate({ projectId: project.id, services });
          }}
        >
          <ServiceFields
            taken={taken}
            services={services}
            onChange={setDraft}
          />
          {add.isError && (
            <p role="alert" className="text-sm text-destructive">
              {add.error.data?.code === "CONFLICT"
                ? "A selected service already exists. Nothing was saved. Review your choices."
                : add.error.data?.code === "TOO_MANY_REQUESTS"
                  ? add.error.message
                  : "Couldn’t save services. Check the project before retrying."}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              Saving won’t start any services.
            </p>
            <Button
              disabled={
                add.isPending ||
                !services.length ||
                services.some((service) => !service.name.trim())
              }
            >
              {add.isPending ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
