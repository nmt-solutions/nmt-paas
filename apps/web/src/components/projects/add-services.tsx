"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@/components/ui/spinner";
import { useConnectingGithub } from "@/components/github/connect-github";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTRPC } from "@/trpc/client";
import type { Service } from "./service-fields";
import { ServicePicker } from "./service-picker";
import { useProjectDraft } from "./project-draft";

export function AddServices({
  project,
  onClose,
}: {
  project: { id: number; name: string; services: Service[] };
  onClose: () => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useProjectDraft(project.id);
  const connecting = useConnectingGithub();
  const taken = new Set(project.services.map((service) => service.kind));
  taken.delete("job");
  // A refetch can reveal a singleton saved in another tab. Keep the
  // remaining names for review and let the owner submit them explicitly.
  const services = draft.services.filter((service) => !taken.has(service.kind));
  const add = useMutation(
    trpc.project.addServices.mutationOptions({
      onSettled: async (_, error) => {
        await queryClient.invalidateQueries({
          queryKey: trpc.project.list.queryKey(),
        });
        if (!error) onClose();
      },
    }),
  );

  return (
    <Dialog
      open
      onOpenChange={() => {
        if (!add.isPending) onClose();
      }}
    >
      <DialogContent className="flex max-h-[90dvh] max-w-2xl flex-col overflow-y-auto p-5 sm:p-6">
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
          className="flex min-h-0 min-w-0 flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!add.isPending && !connecting) {
              add.mutate({ projectId: project.id, services });
            }
          }}
        >
          <div className="min-h-0 overflow-y-auto overscroll-contain p-1">
            <fieldset
              disabled={add.isPending || connecting}
              className="min-w-0"
            >
              <ServicePicker
                taken={taken}
                draft={{ ...draft, services }}
                onChange={(services) => setDraft({ ...draft, services })}
              />
            </fieldset>
          </div>
          {add.isError && (
            <p role="alert" className="text-sm text-destructive">
              {add.error.data?.code === "CONFLICT"
                ? "A selected service already exists. Nothing was saved. Review your choices."
                : add.error.data?.code === "TOO_MANY_REQUESTS" ||
                    add.error.data?.code === "FORBIDDEN"
                  ? add.error.message
                  : add.error.data?.code === "BAD_REQUEST"
                    ? "Check the names, branches and source roots."
                    : "Couldn’t save services. Check the project before retrying."}
            </p>
          )}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t pt-3">
            <p className="text-sm text-muted-foreground">
              Saving won’t start any services.
            </p>
            <Button
              disabled={
                add.isPending ||
                connecting ||
                !services.length ||
                services.some((service) => !service.name.trim())
              }
            >
              {add.isPending && <Spinner data-icon="inline-start" />}
              {add.isPending ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
