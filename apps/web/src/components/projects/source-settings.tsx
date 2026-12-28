"use client";

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { ProjectServices } from "@repo/database/schema";
import type { Repository } from "@/models/repositories";
import { useTRPC } from "@/trpc/client";
import { ports } from "@/config/domains.json";
import ConnectGithub from "@/components/github/connect-github";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const commands = [
  ["installCommand", "Install command", "npm ci"],
  ["buildCommand", "Build command", "npm run build"],
  ["startCommand", "Start command", "npm start"],
] as const;

type SourceProps = {
  projectId: number;
  service: Pick<
    typeof ProjectServices.$inferSelect,
    "id" | "kind" | "name" | "source"
  >;
  onClose: () => void;
};

export function SourceSettings(props: SourceProps) {
  const { service, onClose } = props;
  const { source } = service;
  const trpc = useTRPC();
  const repositories = useQuery({
    ...trpc.github.getUserGithubRepos.queryOptions(),
    retry: false,
  });
  const options = repositories.isError
    ? []
    : (repositories.data?.repositories ?? []);

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-h-[92dvh] gap-3 overflow-y-auto p-5 sm:p-6">
        <DialogHeader>
          <DialogTitle className="wrap-anywhere text-xl font-semibold">
            {service.name} source
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Production
            {source && (
              <>
                {" "}
                · Commit <code>{source.commit.slice(0, 8)}</code>
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {repositories.isPending ? (
          <p role="status" className="text-sm">
            Loading repositories…
          </p>
        ) : (
          <>
            {!options.length && (
              <div className="space-y-3 text-sm">
                <p role="alert">
                  {source
                    ? `Can’t access ${source.repository}.`
                    : "No repositories available."}{" "}
                  Check your GitHub connection.
                </p>
                <div className="flex flex-wrap gap-2">
                  <ConnectGithub serviceId={service.id} />
                  <Button
                    variant="outline"
                    onClick={() => void repositories.refetch()}
                  >
                    Try again
                  </Button>
                </div>
              </div>
            )}
            {(options.length > 0 || source) && (
              <SourceForm {...props} options={options} />
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function SourceForm({
  projectId,
  service,
  onClose,
  options,
}: SourceProps & { options: Repository[] }) {
  const trpc = useTRPC();
  // A push can advance the commit while the Projects page stays open.
  // Refresh its shared query without remounting the owner's draft.
  const { refetch: refreshProjects } = useQuery({
    ...trpc.project.list.queryOptions(),
    refetchOnMount: "always",
  });
  const { kind, source } = service;
  const app = kind === "frontend" || kind === "backend";
  const [repoId, setRepoId] = useState(source?.repoId);
  const [useDefault, setUseDefault] = useState(source?.branch == null);
  const selected = options.find((repo) => repo.id === repoId);
  const save = useMutation(
    trpc.project.saveSource.mutationOptions({
      onSettled: async (_saved, error) => {
        if (error && error.data?.code !== "CONFLICT") return;
        await refreshProjects();
        if (!error) onClose();
      },
    }),
  );

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) {
      return;
    }

    const data = new FormData(event.currentTarget);
    save.mutate({
      projectId,
      serviceId: service.id,
      repoId: selected.id,
      branch: useDefault ? null : String(data.get("branch")),
      rootDirectory: String(data.get("rootDirectory")),
      nodeVersion: String(data.get("nodeVersion")).trim(),
      installCommand: String(data.get("installCommand")),
      buildCommand: String(data.get("buildCommand")),
      startCommand: String(data.get("startCommand")),
      ...(app && { port: Number(data.get("port")) }),
    });
  }

  return (
    <form className="grid min-w-0 gap-3 text-sm" onSubmit={submit}>
      <label className="grid min-w-0 gap-1">
        GitHub repository
        <select
          className="h-11 w-full min-w-0 rounded-lg border border-input bg-card px-3 text-base md:text-sm"
          required
          disabled={!options.length}
          value={selected?.id ?? ""}
          onChange={(event) => setRepoId(Number(event.target.value))}
        >
          <option value="" disabled>
            Choose repository
          </option>
          {options.map((repo) => (
            <option key={repo.id} value={repo.id}>
              {repo.owner.name}/{repo.name}
            </option>
          ))}
        </select>
      </label>
      {source && options.length > 0 && !selected && (
        <p role="alert" className="text-destructive">
          Can’t access {source.repository}. Choose another repository or restore
          GitHub access.
        </p>
      )}
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className="size-4 shrink-0 accent-primary"
          checked={useDefault}
          onChange={(event) => setUseDefault(event.target.checked)}
        />
        Use default branch{selected && ` (${selected.defaultBranch})`}
      </label>
      {!useDefault && (
        <label className="grid gap-1">
          Deployed branch
          <Input
            required
            name="branch"
            maxLength={255}
            defaultValue={source?.branch ?? ""}
          />
        </label>
      )}
      <div className="flex gap-3">
        <label className="grid min-w-0 flex-1 gap-1">
          Source root
          <Input
            required
            name="rootDirectory"
            maxLength={512}
            defaultValue={source?.rootDirectory ?? "."}
          />
        </label>
        {app && (
          <label className="grid w-24 gap-1">
            App port
            <Input
              required
              type="number"
              inputMode="numeric"
              name="port"
              min={1024}
              max={65535}
              defaultValue={source?.port ?? ports[kind]}
            />
          </label>
        )}
      </div>
      <label className="grid gap-1">
        Node.js version
        <Input
          name="nodeVersion"
          maxLength={128}
          defaultValue={source?.nodeVersion ?? ""}
          placeholder="Auto from repository"
          autoComplete="off"
          spellCheck={false}
        />
        <span className="text-xs text-muted-foreground">
          Leave blank to use the repository, or enter a version like 24 or
          22.12.0.
        </span>
      </label>
      {commands.map(([name, label, placeholder]) => (
        <label className="grid gap-1" key={name}>
          {label}
          <Input
            name={name}
            maxLength={1024}
            defaultValue={source?.[name]}
            placeholder={placeholder}
          />
        </label>
      ))}
      {save.isError && (
        <p role="alert" className="text-destructive">
          {save.error.data?.code === "BAD_REQUEST"
            ? "Check the branch, source root, Node.js version and build settings."
            : save.error.message}
        </p>
      )}
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">Saving won’t deploy.</p>
        <Button disabled={save.isPending || !selected}>
          {save.isPending ? "Checking…" : "Save source"}
        </Button>
      </div>
    </form>
  );
}
