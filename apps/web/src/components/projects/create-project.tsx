"use client";

import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { LinkFeedback } from "@/components/link-feedback";
import { useConnectingGithub } from "@/components/github/connect-github";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Field, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useTRPC } from "@/trpc/client";
import activation from "@/config/activation.json";
import { useProjectDraft } from "./project-draft";
import { ServicePicker } from "./service-picker";

export function CreateProject({
  showGithub = false,
}: {
  showGithub?: boolean;
}) {
  const [draft, setDraft] = useProjectDraft();
  const { name, services } = draft;
  const trpc = useTRPC();
  const router = useRouter();
  const create = useMutation(
    trpc.project.create.mutationOptions({
      onSuccess: () => router.push("/projects"),
    }),
  );
  const busy = create.isPending || create.isSuccess;
  const connecting = useConnectingGithub();
  const hasSource = services.some((service) => service.source);
  const needsSource = services.some(
    (service) => service.kind !== "database" && !service.source,
  );

  return (
    <form
      className="glass-panel min-w-0 p-5 sm:p-7"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !connecting) create.mutate({ name, services });
      }}
    >
      <FieldSet disabled={busy || connecting} className="gap-6">
        <Field>
          <label
            htmlFor="project-name"
            className="font-heading text-base font-semibold"
          >
            Project name
          </label>
          <Input
            id="project-name"
            value={name}
            placeholder="e.g. Customer portal"
            onChange={(event) =>
              setDraft({ ...draft, name: event.target.value })
            }
            required
            maxLength={80}
          />
        </Field>
        <ServicePicker
          draft={draft}
          showGithub={showGithub}
          onChange={(services) => setDraft({ ...draft, services })}
        />
      </FieldSet>
      {create.isError && (
        <p className="mt-4 text-sm text-destructive" role="alert">
          {create.error.data?.code === "TOO_MANY_REQUESTS" ||
          create.error.data?.code === "FORBIDDEN"
            ? create.error.message
            : create.error.data?.code === "BAD_REQUEST"
              ? "Check the names, branches and source roots, then try again."
              : "Couldn’t create the project. Check your projects before retrying."}
        </p>
      )}
      <div className="mt-6 flex flex-col gap-4 border-t pt-5 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted-foreground">
          {needsSource
            ? "You can connect a repository later. "
            : "Creating a project is free. "}
          {hasSource && !activation.publicWorkloads
            ? "App deployments are paused. "
            : "Nothing starts automatically. "}
          <Link
            href="/account"
            className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
          >
            Shared limits
            <LinkFeedback label="Opening account" />
          </Link>
        </p>
        <Button
          type="submit"
          disabled={
            busy ||
            connecting ||
            !name.trim() ||
            services.some((service) => !service.name.trim())
          }
          aria-busy={busy}
        >
          {busy && <Spinner data-icon="inline-start" />}
          {create.isSuccess
            ? "Opening projects…"
            : create.isPending
              ? hasSource
                ? "Verifying source…"
                : "Creating project…"
              : "Create project"}
        </Button>
      </div>
    </form>
  );
}
