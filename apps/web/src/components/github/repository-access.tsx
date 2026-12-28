"use client";

import { CheckCircle2, ExternalLink, RefreshCw } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useTRPC } from "@/trpc/client";
import type { Repository } from "@/models/repositories";
import type { ProjectDraft } from "../projects/project-draft";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import ConnectGithub from "./connect-github";

export function useRepositories(enabled = true) {
  const trpc = useTRPC();
  return useQuery(
    trpc.github.getUserGithubRepos.queryOptions(undefined, {
      enabled,
      retry: false,
    }),
  );
}

export function RepositoryAccess({
  query,
  draft,
  serviceId,
  repository,
}: {
  query: ReturnType<typeof useRepositories>;
  draft?: ProjectDraft;
  serviceId?: string;
  repository?: string;
}) {
  const { data, error, isPending, isFetching, refetch } = query;
  if (isPending) {
    return (
      <div role="status" className="flex flex-col gap-2">
        <span className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner /> Checking GitHub access…
        </span>
        <Skeleton className="h-11 w-full rounded-lg" />
      </div>
    );
  }

  const connected = data?.connected && !error;
  const empty = connected && !data.repositories.length;
  const disconnected = !connected && !error;
  const refresh = (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={isFetching}
      onClick={() => void refetch()}
    >
      {isFetching ? (
        <Spinner data-icon="inline-start" />
      ) : (
        <RefreshCw data-icon="inline-start" />
      )}
      {isFetching ? "Refreshing…" : error ? "Try again" : "Refresh"}
    </Button>
  );
  return (
    <div className="flex flex-col gap-3 text-sm">
      {connected && (
        <>
          <div className="flex items-center gap-3">
            <div className="mr-auto flex min-w-0 flex-wrap items-center gap-x-2">
              <span className="inline-flex items-center gap-2 font-medium text-success">
                <CheckCircle2 className="size-4 shrink-0" /> GitHub connected
              </span>
              <span className="min-w-0 wrap-anywhere text-muted-foreground">
                @{data.account}
              </span>
            </div>
            {refresh}
          </div>
          <details open={empty}>
            <summary className="cursor-pointer font-medium text-primary">
              Missing a repository?
            </summary>
            <div className="mt-3 space-y-3">
              <p className="text-muted-foreground">
                <a
                  href="https://github.com/settings/installations"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                >
                  Manage access <ExternalLink className="size-3.5" />
                </a>{" "}
                on GitHub, then refresh this list. Your organization may need to
                approve access.
              </p>
              <p className="text-muted-foreground">
                Connecting a different account changes GitHub access for all
                your projects.
              </p>
              <ConnectGithub draft={draft} serviceId={serviceId} />
            </div>
          </details>
        </>
      )}
      {disconnected && !repository && (
        <div className="flex flex-col gap-1">
          <h3 className="text-lg font-semibold">Connect a GitHub repository</h3>
          <p className="text-muted-foreground">
            Choose which repositories to share on GitHub. You’ll return here to
            pick one for each service.
          </p>
        </div>
      )}
      {(error || empty || (repository && !connected)) && (
        <p role="alert" className="text-muted-foreground">
          {repository && `Can’t access ${repository}. `}
          {empty
            ? "No repositories shared yet."
            : error?.data?.code === "FORBIDDEN" ||
                error?.data?.code === "NOT_FOUND"
              ? "Check the app installation and your organization’s approval on GitHub."
              : "Couldn’t load your repositories. Try again or reconnect GitHub."}
        </p>
      )}
      {!connected && (
        <div className="flex flex-wrap items-center gap-3">
          <ConnectGithub draft={draft} serviceId={serviceId} />
          {error && refresh}
        </div>
      )}
    </div>
  );
}

export function RepositorySelect({
  label = "GitHub repository",
  options,
  repoId,
  onChange,
  optional = false,
}: {
  label?: string;
  options: Repository[];
  repoId?: number;
  onChange: (id: number | undefined) => void;
  optional?: boolean;
}) {
  return (
    <label className="grid min-w-0 gap-2 text-sm">
      {label}
      <select
        className="h-11 w-full min-w-0 rounded-lg border border-input bg-card px-3 text-base focus-visible:ring-2 focus-visible:ring-ring/40 md:text-sm"
        required={!optional}
        disabled={!options.length}
        value={repoId ?? ""}
        onChange={(event) =>
          onChange(event.target.value ? Number(event.target.value) : undefined)
        }
      >
        <option value="" disabled={!optional}>
          Choose repository
        </option>
        {options.map((repo) => (
          <option key={repo.id} value={repo.id}>
            {repo.owner.name}/{repo.name}
          </option>
        ))}
      </select>
    </label>
  );
}
