"use client";

import { useQuery } from "@tanstack/react-query";
import { GitBranch } from "lucide-react";
import { useTRPC } from "@/trpc/client";
import { privateImports } from "@/config/deployment-mode";
import { Button } from "../ui/button";
import Repositories from "./repositories";
import ConnectGithub from "../github/connect-github";

export default function GitHubImport() {
  const trpc = useTRPC();

  const { isPending, isError, data, refetch } = useQuery(
    trpc.github.getGithubConnected.queryOptions(),
  );

  if (isPending) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Checking GitHub access…
      </p>
    );
  }

  if (isError) {
    return (
      <div role="alert" className="space-y-3 text-sm">
        <p>Couldn’t check GitHub access.</p>
        <Button variant="outline" onClick={() => void refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  if (data.connected) {
    if (!privateImports) {
      return (
        <p role="status" className="text-sm">
          GitHub is connected.
        </p>
      );
    }
    return <Repositories />;
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <p className="flex items-center gap-3 text-sm">
        <GitBranch className="size-5 shrink-0 text-primary" />
        Choose which repositories NMT Deploy can access.
      </p>
      <ConnectGithub />
    </div>
  );
}
