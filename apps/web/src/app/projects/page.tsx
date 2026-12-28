"use client";

import {
  ArrowUpRight,
  Loader2,
  MoreVertical,
  Plus,
  Trash2,
} from "lucide-react";
import { FirstProject } from "@/components/projects/first-project";
import Link from "next/link";
import { LinkFeedback } from "@/components/link-feedback";
import { ProjectsLoading } from "@/components/console-loading";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useTRPC } from "@/trpc/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import toast from "@/components/toast/toast";
import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { deploymentSummary } from "@/utils/deployment-status";
import { ProjectRetirementPanel } from "@/components/projects/project-retirement-panel";
import { ServiceRow } from "@/components/projects/service-fields";
import { AddServices } from "@/components/projects/add-services";
import { ServiceRetirements } from "@/components/projects/service-retirement";
import { releasesEnabled } from "@/services/release-policy";
import { DeploymentPause } from "@/components/projects/deployment-pause";

const ProjectsPage = () => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const {
    data: projects,
    isLoading,
    isError,
    refetch,
  } = useQuery(
    trpc.project.list.queryOptions(undefined, {
      refetchInterval: ({ state }) =>
        state.data?.some((project) =>
          project.retiredServices.some((service) => service.pending),
        )
          ? 5000
          : false,
    }),
  );
  const statuses = useQuery(
    trpc.project.appStatuses.queryOptions(undefined, {
      enabled:
        projects?.some((project) =>
          project.services.some((service) => service.source),
        ) ?? false,
      retry: false,
      gcTime: 0,
      refetchInterval: releasesEnabled ? 5000 : false,
    }),
  );
  const [selectedId, setSelectedId] = useState<number>();
  // The target of a dashboard link may appear only after the list loads.
  useEffect(() => {
    if (isLoading || !/^#project-\d+$/.test(window.location.hash)) return;
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, [isLoading]);

  const resumeAdd = useSearchParams().get("add");
  const selected = projects?.find(
    (project) => project.id === (selectedId ?? Number(resumeAdd)),
  );
  const [deletingProjectIds, setDeletingProjectIds] = useState<number[]>([]);
  const [projectToDelete, setProjectToDelete] = useState<{
    id: number;
    name: string;
    hasDatabase: boolean;
  } | null>(null);

  const { mutate: deleteProject, isPending } = useMutation(
    trpc.project.deleteProject.mutationOptions(),
  );

  return (
    <div className="w-full space-y-8">
      {!releasesEnabled && <DeploymentPause />}
      {isError ? (
        <div role="alert" className="space-y-3">
          <p>Couldn’t load your projects.</p>
          <Button variant="outline" onClick={() => refetch()}>
            Try again
          </Button>
        </div>
      ) : isLoading ? (
        <ProjectsLoading />
      ) : !projects?.length ? (
        <FirstProject />
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          {projects.map((project) => (
            <section
              key={project.id}
              aria-labelledby={`project-${project.id}`}
              className="glass-panel min-w-0 p-5 sm:p-6"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h2
                    id={`project-${project.id}`}
                    className="scroll-mt-32 text-xl font-semibold"
                  >
                    {project.name}
                  </h2>
                  <p className="text-xs text-muted-foreground">Production</p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setSelectedId(project.id)}
                >
                  <Plus />
                  Add service
                </Button>
                {isPending && deletingProjectIds.includes(project.id) ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Manage ${project.name}`}
                      >
                        <MoreVertical className="text-muted-foreground" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="w-40" align="end">
                      <DropdownMenuGroup>
                        <DropdownMenuLabel>Actions</DropdownMenuLabel>
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() =>
                            setProjectToDelete({
                              id: project.id,
                              name: project.name,
                              hasDatabase: [
                                ...project.services,
                                ...project.retiredServices,
                              ].some((service) => service.kind === "database"),
                            })
                          }
                        >
                          <Trash2 />
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
              <div className="mt-4 space-y-2">
                {!project.apps.length &&
                  !project.services.length &&
                  !project.retiredServices.length && (
                    <p className="text-sm text-muted-foreground">
                      No services yet
                    </p>
                  )}
                {project.services.map((service) => (
                  <ServiceRow
                    key={service.id}
                    projectId={project.id}
                    environmentId={project.productionEnvironmentId}
                    service={service}
                    appStatus={
                      statuses.isError
                        ? { state: "Status unavailable" }
                        : statuses.isPending
                          ? { state: "Checking…" }
                          : statuses.data[service.id]
                    }
                  />
                ))}
                {project.apps.map((app) => {
                  const latest = [...app.deployments].sort(
                    (a, b) => b.id - a.id,
                  )[0];
                  return (
                    <Link
                      key={app.id}
                      href={`/projects/${project.id}/apps/${app.id}`}
                      className="glass-row group flex items-center justify-between px-3 py-3"
                    >
                      <div>
                        <p className="font-brand font-medium">{app.appName}</p>
                        <p className="text-xs text-muted-foreground">
                          {deploymentSummary(latest)}
                        </p>
                      </div>
                      <LinkFeedback label={`Opening ${app.appName}`}>
                        <ArrowUpRight className="size-4 text-muted-foreground transition group-hover:text-primary" />
                      </LinkFeedback>
                    </Link>
                  );
                })}
                <ServiceRetirements
                  production={{
                    projectId: project.id,
                    environmentId: project.productionEnvironmentId,
                  }}
                  services={project.retiredServices}
                />
              </div>
            </section>
          ))}
        </div>
      )}
      <ProjectRetirementPanel />
      {!isError && selected && (
        <AddServices
          key={selected.id}
          project={{
            ...selected,
            services: [
              ...selected.services,
              ...selected.retiredServices.filter((service) => service.pending),
            ],
          }}
          onClose={() => {
            setSelectedId(undefined);
            if (resumeAdd) window.history.replaceState(null, "", "/projects");
          }}
        />
      )}
      <ConfirmDialog
        open={Boolean(projectToDelete)}
        onOpenChange={(open) => !open && setProjectToDelete(null)}
        title={`Delete ${projectToDelete?.name ?? "project"}?`}
        description={
          projectToDelete?.hasDatabase
            ? "This retires the project. Database disks and backups still count toward storage until you delete them under Retired projects."
            : "This removes the project and its services. If cleanup stops, you can retry it here."
        }
        confirmLabel="Delete project"
        pending={isPending}
        onConfirm={() => {
          if (!projectToDelete) return;
          const current = projectToDelete;
          setDeletingProjectIds((prev) => [...prev, current.id]);
          deleteProject(
            { projectId: current.id },
            {
              onSuccess: (result) => {
                setDeletingProjectIds((prev) =>
                  prev.filter((id) => id !== current.id),
                );
                setProjectToDelete(null);
                toast({
                  title: "Project retired",
                  description:
                    result.retirement?.message ?? "Runtime cleanup pending.",
                  variant: "success",
                });
                void queryClient.invalidateQueries({
                  queryKey: trpc.project.retired.queryKey(),
                });
                refetch();
              },
              onError: (error) => {
                setDeletingProjectIds((prev) =>
                  prev.filter((id) => id !== current.id),
                );
                toast({
                  title: "Could not delete project",
                  description: error.message,
                  variant: "error",
                });
              },
            },
          );
        }}
      />
    </div>
  );
};

export default ProjectsPage;
