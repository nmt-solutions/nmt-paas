"use client";

import { ArrowRight, CirclePause, GitBranch } from "lucide-react";
import {
  RepositoryAccess,
  RepositorySelect,
  useRepositories,
} from "@/components/github/repository-access";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldGroup,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { Repository } from "@/models/repositories";
import type { ProjectDraft, ServiceDraft } from "./project-draft";
import { serviceOptions } from "./service-options";
import { releasesEnabled } from "@/services/release-policy";

export function ServicePicker({
  draft,
  taken,
  showGithub = false,
  onChange,
}: {
  draft: ProjectDraft;
  taken?: ReadonlySet<ServiceDraft["kind"]>;
  showGithub?: boolean;
  onChange: (services: ServiceDraft[]) => void;
}) {
  const { services } = draft;
  const codeServices = services.filter(
    (service) => service.kind !== "database",
  );
  const needsGitHub = showGithub || codeServices.length > 0;
  const repositories = useRepositories(needsGitHub);
  const options = repositories.isError
    ? []
    : (repositories.data?.repositories ?? []);

  return (
    <FieldGroup>
      <FieldSet className="gap-3">
        <FieldLegend>
          {taken ? "Services" : "What are you building?"}
        </FieldLegend>
        {needsGitHub && !releasesEnabled ? (
          <p
            className="flex items-start gap-2 text-sm text-warning"
            role="note"
          >
            <CirclePause aria-hidden className="mt-0.5 size-4 shrink-0" />
            Deployments are paused. You can still save your setup.
          </p>
        ) : (
          !taken && (
            <p className="text-sm text-muted-foreground">
              Choose one or more services, or start with an empty project.
            </p>
          )
        )}
        <div className="grid grid-cols-2 gap-2.5">
          {serviceOptions.map(({ kind, label, description, icon: Icon }) => {
            const disabled = taken?.has(kind);
            const checked =
              disabled || services.some((service) => service.kind === kind);
            return (
              <label
                key={kind}
                className="group flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-card p-3 transition-colors hover:border-primary/60 has-focus-visible:ring-2 has-focus-visible:ring-ring has-data-checked:border-primary has-data-checked:bg-primary/5 has-disabled:cursor-default has-disabled:border-border has-disabled:bg-muted has-disabled:text-muted-foreground sm:p-4"
              >
                <Icon className="size-5 shrink-0 text-primary group-has-disabled:text-muted-foreground" />
                <span className="order-last flex basis-full flex-col gap-0.5 sm:order-none sm:flex-1 sm:basis-auto">
                  <span className="font-heading text-sm font-semibold sm:text-base">
                    {label}
                  </span>
                  <span
                    id={kind + "-detail"}
                    className="text-xs text-muted-foreground"
                  >
                    {disabled ? "Already added" : description}
                  </span>
                </span>
                <Checkbox
                  aria-label={label}
                  aria-describedby={kind + "-detail"}
                  className="ml-auto rounded-sm"
                  disabled={disabled}
                  checked={checked}
                  onCheckedChange={(enabled) => {
                    if (enabled) {
                      onChange([...services, { kind, name: label }]);
                    } else {
                      onChange(
                        services.filter((service) => service.kind !== kind),
                      );
                    }
                  }}
                />
              </label>
            );
          })}
        </div>
      </FieldSet>
      {needsGitHub && (
        <div className="rounded-xl border bg-muted/50 p-4" aria-live="polite">
          <RepositoryAccess query={repositories} draft={draft} />
          {codeServices.length > 1 && options.length > 0 && (
            <p className="mt-3 text-sm text-muted-foreground">
              Choose a repository for each service. If they share a repo, set
              each source root to its folder, such as apps/web or apps/api.
            </p>
          )}
        </div>
      )}
      {services.map((service) => {
        const label = serviceOptions.find(
          (option) => option.kind === service.kind,
        )!.label;
        const showSource =
          service.kind !== "database" &&
          (options.length > 0 || !!service.source);
        function update(next: ServiceDraft) {
          onChange(services.map((item) => (item === service ? next : item)));
        }

        return (
          <FieldGroup
            key={service.kind}
            role="group"
            aria-label={label + " settings"}
            className="gap-3 border-t pt-4"
          >
            <div
              className={
                showSource ? "grid min-w-0 gap-3 sm:grid-cols-2" : "min-w-0"
              }
            >
              <Field>
                <label htmlFor={service.kind + "-name"}>{label} name</label>
                <Input
                  id={service.kind + "-name"}
                  required
                  maxLength={80}
                  value={service.name}
                  onChange={(event) =>
                    update({ ...service, name: event.target.value })
                  }
                />
              </Field>
              {showSource && (
                <RepositorySelect
                  label={label + " repository"}
                  options={options}
                  repoId={service.source?.repoId}
                  optional
                  onChange={(repoId) => {
                    const next: ServiceDraft = {
                      kind: service.kind,
                      name: service.name,
                    };
                    if (repoId) {
                      next.source = {
                        repoId,
                        branch: null,
                        rootDirectory: ".",
                      };
                    }
                    update(next);
                  }}
                />
              )}
            </div>
            {service.source && !repositories.isPending && (
              <InitialSource
                source={service.source}
                repository={options.find(
                  (repo) => repo.id === service.source?.repoId,
                )}
                onChange={(source) => update({ ...service, source })}
                onClear={() =>
                  update({ kind: service.kind, name: service.name })
                }
              />
            )}
          </FieldGroup>
        );
      })}
      {!repositories.isPending &&
        codeServices.length > 1 &&
        codeServices.some((service) => service.source) && (
          <RepositoryAssignments
            services={codeServices}
            repositories={options}
          />
        )}
    </FieldGroup>
  );
}

function RepositoryAssignments({
  services,
  repositories,
}: {
  services: ServiceDraft[];
  repositories: Repository[];
}) {
  return (
    <dl
      aria-label="Repository assignments"
      className="grid gap-3 rounded-xl border bg-muted/50 p-4 text-sm"
    >
      {services.map(({ kind, source }) => {
        const option = serviceOptions.find((item) => item.kind === kind)!;
        const repo = repositories.find((item) => item.id === source?.repoId);
        return (
          <div
            key={kind}
            className="grid grid-cols-[7.25rem_1fr] items-start gap-2"
          >
            <dt className="flex items-center justify-between font-heading font-semibold">
              {option.label}
              <ArrowRight
                aria-hidden="true"
                className="size-3.5 text-muted-foreground"
              />
            </dt>
            <dd className="min-w-0 wrap-anywhere">
              {source && repo ? (
                <>
                  <span className="font-medium">
                    {repo.owner.name}/{repo.name}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {source.branch || repo.defaultBranch}
                    {source.rootDirectory !== "." &&
                      " · " + source.rootDirectory}
                  </span>
                </>
              ) : (
                <span className="text-muted-foreground">
                  {source ? "Check access" : "No repository"}
                </span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

type Selection = NonNullable<ServiceDraft["source"]>;

function InitialSource({
  source,
  repository,
  onChange,
  onClear,
}: {
  source: Selection;
  repository?: Repository;
  onChange: (source: Selection) => void;
  onClear: () => void;
}) {
  if (!repository) {
    return (
      <div role="alert" className="text-sm">
        Check access to the selected repository or{" "}
        <button
          type="button"
          onClick={onClear}
          className="font-medium text-primary hover:underline"
        >
          clear the selection
        </button>
        .
      </div>
    );
  }
  return (
    <div className="grid min-w-0 grid-cols-2 gap-3 text-sm">
      <label className="flex min-w-0 flex-col gap-2">
        <span className="flex items-center gap-1.5">
          <GitBranch className="hidden size-4 text-muted-foreground sm:block" />{" "}
          Deployed branch
        </span>
        <Input
          value={source.branch ?? ""}
          maxLength={255}
          placeholder={repository.defaultBranch + " (default)"}
          onChange={(event) =>
            onChange({ ...source, branch: event.target.value || null })
          }
        />
      </label>
      <label className="flex min-w-0 flex-col gap-2">
        Source root
        <Input
          required
          maxLength={512}
          value={source.rootDirectory}
          placeholder="e.g. apps/web"
          onChange={(event) =>
            onChange({ ...source, rootDirectory: event.target.value })
          }
        />
      </label>
    </div>
  );
}
