"use client";

import {
  AppWindow,
  Database,
  GitBranch,
  ListChecks,
  Server,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useTRPC } from "@/trpc/client";
import postgres from "@/config/postgresql.json";
import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { ProjectServices } from "@repo/database/schema";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@/trpc/routers/_app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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

const options = [
  { kind: "frontend", label: "Frontend", icon: AppWindow },
  { kind: "backend", label: "Backend", icon: Server },
  { kind: "database", label: "Database", icon: Database },
  { kind: "job", label: "Job service", icon: ListChecks },
] as const;

export function ServiceFields({
  taken,
  services,
  onChange,
}: {
  taken?: ReadonlySet<Service["kind"]>;
  services: Service[];
  onChange: (services: Service[]) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-3 text-sm font-medium">
        {taken ? "Services" : "Services (optional)"}
      </legend>
      <div
        className={
          taken
            ? "grid grid-cols-2 gap-2"
            : "grid grid-cols-2 gap-2 sm:grid-cols-4"
        }
      >
        {options.map(({ kind, label, icon: Icon }) => {
          const disabled = taken?.has(kind);
          return (
            <label
              key={kind}
              className="flex cursor-pointer items-center gap-2 rounded-lg border bg-card px-2 py-3 text-sm hover:bg-muted has-checked:border-primary has-checked:bg-primary/5 has-disabled:cursor-default has-disabled:border-border has-disabled:bg-muted has-disabled:text-muted-foreground sm:px-3"
            >
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-primary"
                disabled={disabled}
                checked={
                  disabled || services.some((service) => service.kind === kind)
                }
                onChange={(event) => {
                  if (event.target.checked) {
                    onChange([...services, { kind, name: label }]);
                  } else {
                    onChange(
                      services.filter((service) => service.kind !== kind),
                    );
                  }
                }}
              />
              <Icon className="hidden size-4 text-muted-foreground sm:block" />
              {label}
            </label>
          );
        })}
      </div>
      {services.map((service) => {
        const option = options.find(({ kind }) => kind === service.kind);
        return (
          <label
            key={service.kind}
            className="mt-3 grid items-center gap-2 text-sm sm:grid-cols-[9rem_1fr]"
          >
            {option?.label} name
            <Input
              required
              maxLength={80}
              value={service.name}
              onChange={(event) => {
                const name = event.target.value;
                onChange(
                  services.map((item) =>
                    item === service ? { ...item, name } : item,
                  ),
                );
              }}
            />
          </label>
        );
      })}
    </fieldset>
  );
}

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
  const router = useRouter();
  const resumeSource = useSearchParams().get("source") === service.id;
  const [editing, setEditing] = useState(false);
  const option = options.find(({ kind }) => kind === service.kind);
  if (!option) return null;
  const status = service.source ? appStatus : undefined;

  return (
    <div
      role="group"
      aria-label={service.name}
      className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3"
    >
      <option.icon className="size-4 shrink-0 text-primary" />
      <div className="min-w-0 flex-1 basis-40 wrap-anywhere">
        <p className="font-brand font-medium">{service.name}</p>
        <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
          {service.name !== option.label && <span>{option.label}</span>}
          <span
            className={status?.serving ? "font-medium text-success" : undefined}
          >
            {service.kind === "database" ? (
              <DatabaseStatus projectId={projectId} serviceId={service.id} />
            ) : (
              (status?.state ?? "Not running")
            )}
          </span>
        </p>
        {service.source && (
          <p className="mt-1 flex items-center gap-1 text-xs">
            <GitBranch className="size-3 shrink-0 text-muted-foreground" />
            {status?.serving ? (
              <span>
                <code>{status.serving.commit.slice(0, 8)}</code> · Port{" "}
                {status.serving.port}
              </span>
            ) : (
              <span>{service.source.resolvedBranch}</span>
            )}
          </p>
        )}
      </div>
      <HardwareSettings projectId={projectId} service={service} />
      {(service.kind === "frontend" || service.kind === "backend") && (
        <DomainSettings projectId={projectId} service={service} />
      )}
      {service.kind !== "database" && (
        <ConnectionSettings projectId={projectId} service={service} />
      )}
      <SecretSettings projectId={projectId} service={service} />
      {service.kind !== "database" && (
        <ArtifactSettings projectId={projectId} service={service} />
      )}
      {service.kind !== "database" && (
        <Button
          size="sm"
          variant="outline"
          aria-label={`Source for ${service.name}`}
          onClick={() => setEditing(true)}
        >
          Source
        </Button>
      )}
      {service.kind !== "database" && (editing || resumeSource) && (
        <SourceSettings
          projectId={projectId}
          service={service}
          onClose={() => {
            setEditing(false);
            if (resumeSource) {
              router.replace("/projects", { scroll: false });
            }
          }}
        />
      )}
      {service.source && service.kind !== "database" && (
        <ReleaseSettings projectId={projectId} service={service} />
      )}
      <RetireService
        production={{ projectId, environmentId }}
        service={service}
      />
    </div>
  );
}
