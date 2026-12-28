"use client";

import { useIsMutating, useMutation } from "@tanstack/react-query";
import { Spinner } from "../ui/spinner";
import { useContext, useEffect } from "react";
import { ConsoleOwner } from "@/providers/app-sidebar-provider";
import { useTRPC } from "@/trpc/client";
import { draftKey, type ProjectDraft } from "../projects/project-draft";
import { Button } from "../ui/button";

const destinationKey = "github.destination";

export function useConnectingGithub() {
  const trpc = useTRPC();
  return useIsMutating({ mutationKey: trpc.github.pathKey() }) > 0;
}

export function githubReturnPath() {
  try {
    const destination = sessionStorage.getItem(destinationKey);
    sessionStorage.removeItem(destinationKey);
    if (destination === "new") return "/projects/new?resume=github";
    if (destination?.startsWith("add:")) {
      return "/projects?add=" + encodeURIComponent(destination.slice(4));
    }
    if (destination?.startsWith("source:")) {
      return "/projects?source=" + encodeURIComponent(destination.slice(7));
    }
  } catch {
    // Only return to known console routes, with or without tab storage.
  }
  return "/projects/new?source=github";
}

export function connectionError(code?: string) {
  switch (code) {
    case "PRECONDITION_FAILED":
      return "GitHub authorization isn’t configured. Contact the console administrator.";
    case "BAD_REQUEST":
      return "This connection link is invalid or expired. Start a new connection and finish within 15 minutes.";
    case "FORBIDDEN":
      return "Use a GitHub account with access to the installed app. Check organization approval and single sign-on.";
    case "TOO_MANY_REQUESTS":
      return "Too many requests. Wait a minute and try again.";
    default:
      return "Couldn’t verify access with GitHub. Try again or use an existing installation.";
  }
}

export default function ConnectGithub({
  serviceId,
  draft,
}: {
  serviceId?: string;
  draft?: ProjectDraft;
}) {
  const trpc = useTRPC();
  const owner = useContext(ConsoleOwner);
  function leave({ url }: { url: string }) {
    try {
      sessionStorage.removeItem(destinationKey);
      sessionStorage.removeItem(draftKey);
      if (draft && owner) {
        sessionStorage.setItem(draftKey, JSON.stringify({ ...draft, owner }));
        sessionStorage.setItem(
          destinationKey,
          draft.projectId ? "add:" + draft.projectId : "new",
        );
      } else if (serviceId) {
        sessionStorage.setItem(destinationKey, "source:" + serviceId);
      }
    } catch {
      // GitHub authorization still works without tab storage.
    }
    window.location.assign(url);
  }

  const connect = useMutation(trpc.github.connectGithub.mutationOptions());
  const authorize = useMutation(trpc.github.authorizeGithub.mutationOptions());
  const installing = connect.isPending || connect.isSuccess;
  const authorizing = authorize.isPending || authorize.isSuccess;
  const pending = installing || authorizing;
  const error = connect.error ?? authorize.error;
  const { reset: resetConnect } = connect;
  const { reset: resetAuthorize } = authorize;

  useEffect(() => {
    // Browser Back can restore the disabled button from the back/forward cache.
    function restore(event: PageTransitionEvent) {
      if (!event.persisted) return;
      resetConnect();
      resetAuthorize();
    }
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, [resetConnect, resetAuthorize]);

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Button
        type="button"
        disabled={pending}
        onClick={() => {
          authorize.reset();
          connect.mutate(undefined, { onSuccess: leave });
        }}
      >
        {installing ? (
          <Spinner data-icon="inline-start" />
        ) : (
          <span
            aria-hidden="true"
            className="size-5 bg-current [mask:url('/assets/git/github.svg')_center/contain_no-repeat]"
          />
        )}
        {installing ? "Opening GitHub…" : "Connect GitHub"}
      </Button>
      <button
        type="button"
        disabled={pending}
        className="inline-flex items-center gap-2 py-2 text-sm font-medium text-primary hover:underline disabled:opacity-60"
        onClick={() => {
          connect.reset();
          authorize.mutate({}, { onSuccess: leave });
        }}
      >
        {authorizing && <Spinner />}
        {authorizing ? "Opening GitHub…" : "Use existing installation"}
      </button>
      {error && (
        <p role="alert" className="basis-full text-sm text-destructive">
          {connectionError(error.data?.code)}
        </p>
      )}
    </div>
  );
}
