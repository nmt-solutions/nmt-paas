"use client";

import { Button } from "@/components/ui/button";
import { useTRPC } from "@/trpc/client";
import { useMutation } from "@tanstack/react-query";
import { GitBranch, Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useEffect, useRef } from "react";

const importPage = "/projects/new?source=github";

const ConnectGithub = ({
  searchParams,
}: {
  searchParams: Promise<{
    installation_id?: string;
    state?: string;
    code?: string;
  }>;
}) => {
  const { installation_id: installationId, state, code } = use(searchParams);
  const trpc = useTRPC();
  const { mutate, isError } = useMutation(
    trpc.github.verifyGithubInstall.mutationOptions(),
  );

  const router = useRouter();

  const submittedCallback = useRef<string | null>(null);

  useEffect(() => {
    if (!installationId || !state || !code) {
      return;
    }

    const callback = JSON.stringify([installationId, state, code]);
    if (submittedCallback.current === callback) {
      return;
    }

    submittedCallback.current = callback;
    mutate(
      { installationId, state, code },
      { onSuccess: () => router.replace(importPage) },
    );
  }, [installationId, state, code, mutate, router]);

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="glass-panel w-full max-w-md p-8 text-center">
        <div className="mx-auto grid size-12 place-items-center rounded-2xl bg-primary/10 text-primary">
          <GitBranch className="size-6" />
        </div>
        {isError || !installationId || !state || !code ? (
          <div className="mt-5">
            <h1 className="text-xl font-semibold">GitHub connection failed</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Return to the import screen and reconnect GitHub.
            </p>
            <Button className="mt-5" asChild>
              <Link href={importPage} replace>
                Back to import
              </Link>
            </Button>
          </div>
        ) : (
          <div className="mt-5">
            <Loader2 className="mx-auto size-5 animate-spin text-primary" />
            <h1 className="mt-4 text-xl font-semibold">Connecting GitHub</h1>
          </div>
        )}
      </div>
    </main>
  );
};

export default ConnectGithub;
