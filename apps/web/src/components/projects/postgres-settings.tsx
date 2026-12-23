"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Target = {
  projectId: number;
  environmentId: string;
  serviceId: string;
  requestId: string;
  executionId: string;
};

type Policy = {
  version: number;
  addresses: string[];
  externalHost: string | null;
};

async function request(
  { projectId, serviceId, ...scope }: Target,
  command: object,
) {
  const response = await fetch(
    `/api/projects/${projectId}/services/${serviceId}/postgres`,
    {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...scope, ...command }),
    },
  );
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function ExternalAccess({ target }: { target: Target }) {
  const { data, refetch, isError } = useQuery<Policy>({
    queryKey: ["postgresAccess", target],
    queryFn: () => request(target, { action: "read" }),
    gcTime: 0,
    retry: false,
    refetchInterval: 5000,
  });
  const [draft, setDraft] = useState<{ addresses: string; version: number }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (isError) return <p role="alert">External access status unavailable.</p>;
  if (!data) return <p>Checking external access…</p>;
  const policy = data;
  const enabled = policy.addresses.length > 0;
  async function change(enable: boolean) {
    const addresses = (draft?.addresses ?? policy.addresses.join(", "))
      .split(",")
      .map((item) => item.trim());
    setBusy(true);
    setError("");
    try {
      await request(
        target,
        enable
          ? {
              action: "enable",
              version: draft?.version ?? policy.version,
              addresses,
            }
          : { action: "disable", version: policy.version },
      );
      setDraft(undefined);
    } catch (error) {
      setError(
        error instanceof Error && error.message === "400"
          ? "Enter up to 32 individual IPv4 or IPv6 addresses."
          : "Check the latest access settings and try again.",
      );
      setDraft(undefined);
    } finally {
      await refetch();
      setBusy(false);
    }
  }
  return (
    <details className="min-w-0 border-t pt-2">
      <summary className="cursor-pointer font-medium">
        {enabled ? "External access on" : "External access off"}
      </summary>
      <div className="mt-3 grid gap-2">
        {enabled && (
          <>
            <code className="break-all text-xs">
              {policy.externalHost}:5432
            </code>
            <p className="break-all text-xs">{policy.addresses.join(", ")}</p>
          </>
        )}
        <p className="text-xs text-muted-foreground">
          TLS required. Separate individual addresses with commas. Access ends
          when the database stops.
        </p>
        {policy.externalHost && (
          <label className="grid gap-1">
            Allowed IP addresses
            <Input
              value={draft?.addresses ?? policy.addresses.join(", ")}
              onChange={(event) =>
                setDraft({
                  addresses: event.target.value,
                  version: draft?.version ?? policy.version,
                })
              }
              disabled={busy}
              autoComplete="off"
            />
          </label>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {enabled && (
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => void change(false)}
            >
              Disable external access
            </Button>
          )}
          {policy.externalHost && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void change(true)}
            >
              {enabled ? "Update addresses" : "Enable external access"}
            </Button>
          )}
        </div>
      </div>
    </details>
  );
}

export function PostgresSettings({ target }: { target: Target }) {
  const [password, setPassword] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const { serviceId } = target;
  async function reveal() {
    setFailed(false);
    setBusy(true);
    try {
      setPassword((await request(target, { action: "password" })).password);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground">Private connection · TLS</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => (password ? setPassword(undefined) : void reveal())}
        >
          {password ? "Hide password" : "Show password"}
        </Button>
      </div>
      <code className="break-all text-xs">
        {serviceId}.postgres.internal:5432
      </code>
      <p className="text-xs">
        Database <code>postgres</code> · User <code>nmt_consumer</code>
      </p>
      {password && (
        <Input
          aria-label="Consumer password"
          readOnly
          value={password}
          onFocus={(event) => event.target.select()}
        />
      )}
      <ExternalAccess target={target} />
      {failed && (
        <p role="alert">Password unavailable. Check the database status.</p>
      )}
    </div>
  );
}
