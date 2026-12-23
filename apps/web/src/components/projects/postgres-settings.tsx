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
  sleeping: boolean;
  idle: {
    version: number;
    seconds: number | null;
    minimum: number;
    canDisable: boolean;
    alwaysOn: boolean;
  };
  storage: {
    limit: number;
    reserve: number;
    usage?: {
      dataBytes: number;
      protectedBytes: number;
      observedAt: number;
      pressure: "normal" | "warning" | "suspended";
    };
  };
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

function Storage({ limit, reserve, usage }: Policy["storage"]) {
  if (!usage)
    return <p role="alert">Data usage unavailable. Connections paused.</p>;
  const full = usage.dataBytes >= limit;
  const percent = Math.floor((usage.dataBytes * 100) / limit);
  const dataPercent = percent === 0 && usage.dataBytes > 0 ? "<1" : percent;
  const reservePercent = Math.floor((usage.protectedBytes * 100) / reserve);
  return (
    <>
      {usage.pressure === "suspended" ? (
        <p role="alert">
          Connections paused to protect recovery space. Data retained.
        </p>
      ) : usage.pressure === "warning" ? (
        <p role="alert">Recovery space is running low. Reduce writes.</p>
      ) : null}
      {full && (
        <p role="alert">Data full. Free space before adding more data.</p>
      )}
      <details className="min-w-0 border-t pt-2">
        <summary className="cursor-pointer font-medium">
          Data usage · {dataPercent}%
        </summary>
        <dl className="mt-2 grid gap-1 text-xs text-muted-foreground">
          <dt>Stored data and indexes</dt>
          <dd>
            {usage.dataBytes.toLocaleString("en-US")} of{" "}
            {limit.toLocaleString("en-US")} bytes
          </dd>
          <dt>Recovery space · {reservePercent}%</dt>
          <dd>
            {usage.protectedBytes.toLocaleString("en-US")} of{" "}
            {reserve.toLocaleString("en-US")} bytes
          </dd>
        </dl>
        <p className="mt-1 text-xs text-muted-foreground">
          Measured {new Date(usage.observedAt).toLocaleTimeString()}
        </p>
      </details>
    </>
  );
}

function idleLabel(seconds: number | null) {
  if (seconds === null) return "Always on";
  if (seconds % 60 !== 0) return `Suspend after ${seconds} seconds`;
  const minutes = seconds / 60;
  return `Suspend after ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

function IdleSettings({
  target,
  idle,
  refresh,
}: {
  target: Target;
  idle: Policy["idle"];
  refresh: () => Promise<unknown>;
}) {
  const [always, setAlways] = useState(idle.seconds === null);
  const [seconds, setSeconds] = useState(String(idle.seconds ?? idle.minimum));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const label = idleLabel(idle.seconds);
  if (idle.alwaysOn || !idle.canDisable) {
    return <p className="text-xs text-muted-foreground">{label} · Required</p>;
  }

  async function save() {
    setBusy(true);
    setFailed(false);
    try {
      await request(target, {
        action: "idle",
        version: idle.version,
        seconds: always ? null : Number(seconds),
      });
    } catch {
      setFailed(true);
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  return (
    <details className="min-w-0 border-t pt-2">
      <summary className="cursor-pointer font-medium">{label}</summary>
      <div className="mt-2 grid gap-2">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={always}
            disabled={busy}
            onChange={(event) => setAlways(event.target.checked)}
          />
          Keep running
        </label>
        {!always && (
          <label className="grid gap-1">
            Idle time in seconds (minimum {idle.minimum})
            <Input
              type="number"
              min={idle.minimum}
              disabled={busy}
              value={seconds}
              onChange={(event) => setSeconds(event.target.value)}
            />
          </label>
        )}
        <p className="text-xs text-muted-foreground">
          {always
            ? "Idle time counts toward your compute allowance."
            : "Idle connections close. Reconnect to wake the database."}
        </p>
        {failed && (
          <p role="alert">Check the latest idle settings and try again.</p>
        )}
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={
            busy ||
            (!always &&
              (!Number.isSafeInteger(Number(seconds)) ||
                Number(seconds) < idle.minimum))
          }
          onClick={() => void save()}
        >
          Save idle settings
        </Button>
      </div>
    </details>
  );
}

function DatabaseStatus({ target }: { target: Target }) {
  const { data, refetch, isError } = useQuery<Policy>({
    queryKey: ["postgresAccess", target],
    queryFn: () => request(target, { action: "read" }),
    gcTime: 0,
    retry: false,
    refetchInterval: 2500,
  });
  const [draft, setDraft] = useState<{ addresses: string; version: number }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (isError)
    return <p role="alert">Storage and access status unavailable.</p>;
  if (!data) return <p>Checking storage and access…</p>;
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
    <>
      {!policy.sleeping && (
        <>
          <Storage {...policy.storage} />
          <IdleSettings
            key={policy.idle.version}
            target={target}
            idle={policy.idle}
            refresh={refetch}
          />
        </>
      )}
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
            when you stop the database.
          </p>
          {policy.externalHost && !policy.sleeping && (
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
            {policy.externalHost &&
              !policy.sleeping &&
              policy.storage.usage &&
              policy.storage.usage.pressure !== "suspended" && (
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
    </>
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
      <DatabaseStatus target={target} />
      {failed && (
        <p role="alert">Password unavailable. Check the database status.</p>
      )}
    </div>
  );
}
