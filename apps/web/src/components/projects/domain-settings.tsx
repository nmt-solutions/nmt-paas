"use client";

import { FormLoading } from "@/components/console-loading";

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@/trpc/routers/_app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useTRPC } from "@/trpc/client";

type Domain =
  inferRouterOutputs<AppRouter>["project"]["domains"]["entries"][number];

function verificationStatus(entry: Domain) {
  if (entry.current) return "Ownership verified";
  if (entry.incomplete) return "Verification incomplete";
  if (entry.failure) return "Verification failed";
  if (entry.verifiedAt) return "Verification expired";
  return "Awaiting verification";
}

export function DomainSettings({
  projectId,
  service,
}: {
  projectId: number;
  service: { id: string; name: string };
}) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Domains for ${service.name}`}
        >
          Domains
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] overflow-y-auto p-5 sm:p-6">
        <DialogHeader>
          <DialogTitle className="text-xl font-semibold">Domains</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {service.name} · Production
          </DialogDescription>
        </DialogHeader>
        <Domains projectId={projectId} serviceId={service.id} />
      </DialogContent>
    </Dialog>
  );
}

function Domains(service: { projectId: number; serviceId: string }) {
  const trpc = useTRPC();
  const [name, setName] = useState("");
  const query = useQuery(
    trpc.project.domains.queryOptions(service, {
      gcTime: 0,
      retry: false,
      refetchInterval: 10000,
    }),
  );
  const change = useMutation(
    trpc.project.changeDomain.mutationOptions({
      onSuccess: (_, input) => {
        if (input.action === "add") setName("");
      },
      onSettled: async () => {
        await query.refetch();
      },
    }),
  );
  if (query.isPending) return <FormLoading label="Loading domains…" />;
  if (query.isError) return <p role="alert">Domains are unavailable.</p>;
  const { entries, environmentId, verification } = query.data;
  const scope = { ...service, environmentId };
  return (
    <div className="grid min-w-0 gap-4 text-sm">
      {entries.map((entry) => {
        const { domain, id, failure, verifiedAt, current, url } = entry;
        return (
          <div
            key={id}
            className="grid min-w-0 gap-3 rounded-lg border bg-card p-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1 basis-36">
                <p className="font-medium wrap-anywhere">{domain}</p>
                <p role="status" className="text-xs text-muted-foreground">
                  {verificationStatus(entry)}
                </p>
              </div>
              <Button
                size="sm"
                disabled={!verification || change.isPending}
                onClick={() =>
                  change.mutate({ ...scope, action: "verify", id })
                }
              >
                {current ? "Recheck" : "Verify"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={change.isPending}
                onClick={() =>
                  change.mutate({ ...scope, action: "remove", id })
                }
              >
                Remove
              </Button>
            </div>
            {entry.expiresAt && (
              <p className="text-xs text-muted-foreground">
                Recheck by{" "}
                <time dateTime={entry.expiresAt.toISOString()}>
                  {entry.expiresAt.toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </time>
              </p>
            )}
            {failure && !entry.incomplete && (
              <p className="text-xs">
                {failure === "conflict"
                  ? "This domain is already in use. Remove its existing binding first."
                  : "Check the TXT record below. Allow time for DNS changes, then verify again."}
              </p>
            )}
            {url ? (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="w-fit text-primary hover:underline"
              >
                Open domain
              </a>
            ) : (
              current && <p className="text-xs">HTTPS routing is paused.</p>
            )}
            <details className="border-t pt-2 text-xs">
              <summary className="cursor-pointer">DNS record</summary>
              <p className="my-2 text-muted-foreground">
                Add a TXT record with this name and value.
              </p>
              <code className="block wrap-anywhere">_nmt.{domain}</code>
              <code className="block wrap-anywhere">nmt-verification={id}</code>
              {verifiedAt && (
                <p className="mt-2">
                  Last verified{" "}
                  <time dateTime={verifiedAt.toISOString()}>
                    {verifiedAt.toLocaleString()}
                  </time>
                </p>
              )}
              {url && (
                <CheckHTTPS
                  key={verifiedAt?.toISOString()}
                  {...scope}
                  id={id}
                />
              )}
            </details>
          </div>
        );
      })}
      {!verification && (
        <p className="text-muted-foreground">Verification is paused.</p>
      )}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          change.mutate({ ...scope, action: "add", domain: name.trim() });
        }}
      >
        <label className="grid min-w-0 flex-1 basis-44 gap-2 font-medium">
          Domain name
          <Input
            required
            maxLength={248}
            placeholder="www.example.com"
            value={name}
            disabled={change.isPending}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <Button disabled={change.isPending}>Add domain</Button>
      </form>
      {change.isError && (
        <p role="alert">
          {change.error.data?.code === "BAD_REQUEST"
            ? "Use a domain you control, without a protocol, port or path."
            : "Couldn’t update this domain. Check your access and try again."}
        </p>
      )}
    </div>
  );
}

function CheckHTTPS(input: {
  projectId: number;
  serviceId: string;
  environmentId: string;
  id: string;
}) {
  const trpc = useTRPC();
  const check = useMutation(trpc.project.checkDomainHTTPS.mutationOptions());
  const messages = {
    unconfigured: "No public address is approved for this check.",
    ok: "The service responded over HTTPS.",
    failed: "Couldn’t confirm HTTPS. Check DNS and service readiness.",
  };
  return (
    <div className="mt-2 grid justify-items-start gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={check.isPending}
        onClick={() => check.mutate(input)}
      >
        Check HTTPS
      </Button>
      {check.data && <p>{messages[check.data]}</p>}
      {check.isError && (
        <p role="alert">
          This domain is unavailable. Check its current status.
        </p>
      )}
    </div>
  );
}
