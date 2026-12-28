"use client";

import {
  githubReturnPath,
  connectionError,
} from "@/components/github/connect-github";
import { Button } from "@/components/ui/button";
import { useTRPC } from "@/trpc/client";
import { useMutation } from "@tanstack/react-query";
import { GitBranch, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { use, useEffect, useRef, useTransition } from "react";

export default function ConnectGithub({
  searchParams,
}: PageProps<"/connect/github">) {
  const params = use(searchParams);
  const {
    installation_id: installationId,
    state,
    code,
    error,
    setup_action,
  } = params;
  const router = useRouter();
  const [returning, startTransition] = useTransition();
  const trpc = useTRPC();
  const submitted = useRef(false);

  function goBack() {
    const path = githubReturnPath();
    startTransition(() => router.replace(path));
  }

  const {
    mutate: verify,
    data,
    error: verificationError,
  } = useMutation(
    trpc.github.verifyGithubInstall.mutationOptions({
      onSuccess(result) {
        if (result.app) goBack();
      },
    }),
  );
  const authorize = useMutation(
    trpc.github.authorizeGithub.mutationOptions({
      onSuccess: ({ url }) => window.location.replace(url),
    }),
  );
  const { mutate: continueAuthorization } = authorize;
  const waiting = setup_action === "request";
  const invalid =
    !state ||
    typeof state !== "string" ||
    !!error ||
    waiting ||
    Array.isArray(installationId) ||
    Array.isArray(code) ||
    (!code && !installationId);

  useEffect(() => {
    if (submitted.current || invalid) return;
    submitted.current = true;
    if (code) {
      verify({
        ...(installationId !== undefined && { installationId }),
        state,
        code,
      });
    } else {
      // A setup redirect alone proves nothing. Exchange a user code before linking.
      continueAuthorization({ installationId, state });
    }
  }, [code, installationId, state, invalid, verify, continueAuthorization]);

  const failure = verificationError ?? authorize.error;
  const choices = data?.choices;
  const leaving = authorize.isPending || authorize.isSuccess;
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="glass-panel flex w-full max-w-md flex-col items-center gap-4 p-8 text-center">
        <GitBranch className="size-7 text-primary" />
        {invalid || failure ? (
          <>
            <h1 className="text-xl font-semibold">
              {waiting ? "Approval requested" : "GitHub connection failed"}
            </h1>
            <p role="alert" className="text-sm text-muted-foreground">
              {waiting
                ? "Once your organization approves the GitHub App, come back and choose Use existing installation."
                : error === "access_denied"
                  ? "GitHub access was declined. Go back to try again or finish setup later."
                  : failure
                    ? connectionError(failure.data?.code)
                    : "The GitHub link is incomplete. Go back and start a new connection."}
            </p>
            <Button disabled={returning} onClick={goBack}>
              {returning ? "Returning…" : "Go back"}
            </Button>
          </>
        ) : choices && !leaving ? (
          <>
            <h1 className="text-xl font-semibold">Choose a GitHub account</h1>
            <p className="text-sm text-muted-foreground">
              Confirm the account whose repositories you want to use.
            </p>
            {choices.map(({ id, login }) => (
              <Button
                key={id}
                variant="outline"
                className="w-full"
                onClick={() =>
                  continueAuthorization({ state, installationId: String(id) })
                }
              >
                {login}
              </Button>
            ))}
            <Button variant="ghost" disabled={returning} onClick={goBack}>
              Go back
            </Button>
          </>
        ) : (
          <div role="status" className="flex items-center gap-2">
            <Loader2 className="size-5 animate-spin text-primary" />
            <h1 className="text-xl font-semibold">
              {leaving
                ? "Opening GitHub…"
                : returning || data?.app
                  ? "GitHub connected"
                  : "Connecting GitHub…"}
            </h1>
          </div>
        )}
      </div>
    </main>
  );
}
