"use client";

import { Folder, GitBranch } from "lucide-react";
import { serviceOptions } from "./service-options";
import { useQuery } from "@tanstack/react-query";
import { useTRPC } from "@/trpc/client";
import postgres from "@/config/postgresql.json";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import type { ProjectServices } from "@repo/database/schema";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@/trpc/routers/_app";
import { Button } from "@/components/ui/button";
import { SourceSettings } from "./source-settings";
import { HardwareSettings, reservationStatus } from "./hardware-settings";
import { stopReasons } from "./postgres-disks";
import { ArtifactSettings } from "./artifact-settings";
import { SecretSettings } from "./secret-settings";
import { ConnectionSettings } from "./connection-settings";
import { DomainSettings } from "./domain-settings";
import { ReleaseSettings } from "./release-settings";
import { RetireService } from "./service-retirement";

export type Service = Pick<
  typeof ProjectServices.$inferSelect,
  "kind" | "name"
>;

function DatabaseStatus({
  projectId,
  serviceId,
}: {
  projectId: number;
  serviceId: string;
}) {
  const trpc = useTRPC();
  const { data, isError, isLoading } = useQuery(
    trpc.project.startStatus.queryOptions(
      { projectId, serviceId, hook: false },
      {
        enabled: postgres.enabled,
        retry: false,
        gcTime: 0,
        refetchInterval: 5000,
      },
    ),
  );
  if (isLoading) return "Checking…";
  if (isError) return "Status unavailable";
  if (data?.state === "waiting" || data?.state === "reserved")
    return reservationStatus(data);
  if (data?.state === "recovery") {
    if (data.execution?.state === "running")
      return `PostgreSQL ${data.execution.postgres} running`;
    if (data.execution?.confirming) return "Waiting for the database…";
    return "Recovery required";
  }
  if (data?.execution?.postgresStopReason === "quota" && !data.exhausted)
    return "Stopped after compute ran out";
  if (data?.execution?.state === "stopped" && data.execution.postgresStopReason)
    return stopReasons[data.execution.postgresStopReason];
  return "Not running";
}

export function ServiceRow({
  service,
  projectId,
  environmentId,
  appStatus,
}: {
  service: Pick<
    typeof ProjectServices.$inferSelect,
    "id" | "kind" | "name" | "source"
  >;
  projectId: number;
  environmentId: string;
  appStatus?: inferRouterOutputs<AppRouter>["project"]["appStatuses"][string];
}) {
  const resumeSource = useSearchParams().get("source") === service.id;
  const [editing, setEditing] = useState(false);
  const option = serviceOptions.find(({ kind }) => kind === service.kind);
  if (!option) return null;
  const status = service.source ? appStatus : undefined;
  const database = service.kind === "database";

  return (
    <div
      role="group"
      aria-label={service.name}
      className="flex min-w-0 flex-col rounded-xl border bg-card"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3 sm:px-4">
        <option.icon className="size-5 shrink-0 text-primary" />
        <div className="min-w-0 flex-1 basis-28 wrap-anywhere">
          <p className="font-brand font-medium">{service.name}</p>
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {service.name !== option.label && <span>{option.label}</span>}
            <span
              className={
                status?.serving ? "font-medium text-success" : undefined
              }
            >
              {database ? (
                <DatabaseStatus projectId={projectId} serviceId={service.id} />
              ) : (
                (status?.state ?? "Not running")
              )}
            </span>
          </p>
        </div>
        {database ? (
          <HardwareSettings projectId={projectId} service={service} />
        ) : service.source ? (
          <ReleaseSettings
            projectId={projectId}
            service={service}
            editSource={() => setEditing(true)}
          />
        ) : (
          <Button
            size="sm"
            variant="secondary"
            aria-label={`Source for ${service.name}`}
            aria-description="Connect a GitHub repository"
            onClick={() => setEditing(true)}
          >
            <GitBranch data-icon="inline-start" /> Connect repo
          </Button>
        )}
        {service.source && (
          <div className="flex min-w-0 basis-full flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span className="min-w-0 wrap-anywhere">
              {service.source.repository}
            </span>
            <span className="inline-flex items-center gap-1">
              <GitBranch className="size-3 shrink-0" />
              <span className="min-w-0 wrap-anywhere">
                {service.source.resolvedBranch}
              </span>
            </span>
            {service.source.rootDirectory !== "." && (
              <span className="inline-flex min-w-0 items-center gap-1">
                <Folder className="size-3 shrink-0" />
                <span className="min-w-0 wrap-anywhere">
                  {service.source.rootDirectory}
                </span>
              </span>
            )}
            {status?.serving && (
              <span>
                <code>{status.serving.commit.slice(0, 8)}</code> · Port{" "}
                {status.serving.port}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-0.5 border-t px-1 py-1">
        {service.source && !database && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Source for ${service.name}`}
            onClick={() => setEditing(true)}
          >
            Source
          </Button>
        )}
        {!database && (
          <HardwareSettings projectId={projectId} service={service} />
        )}
        {(service.kind === "frontend" || service.kind === "backend") && (
          <DomainSettings projectId={projectId} service={service} />
        )}
        {!database && (
          <ConnectionSettings projectId={projectId} service={service} />
        )}
        <SecretSettings projectId={projectId} service={service} />
        {!database && (
          <ArtifactSettings projectId={projectId} service={service} />
        )}
        <RetireService
          production={{ projectId, environmentId }}
          service={service}
        />
      </div>
      {!database && (editing || resumeSource) && (
        <SourceSettings
          projectId={projectId}
          service={service}
          onClose={() => {
            setEditing(false);
            if (resumeSource) {
              window.history.replaceState(null, "", "/projects");
            }
          }}
        />
      )}
    </div>
  );
}
