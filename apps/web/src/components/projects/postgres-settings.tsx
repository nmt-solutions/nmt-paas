"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { backupView } from "@/services/postgres-backups";
import type { PostgresUpgrade } from "@repo/database/schema";

type Target = {
  projectId: number;
  environmentId: string;
  serviceId: string;
  requestId: string;
  executionId: string;
};

type Policy = {
  upgrade?: PostgresUpgrade;
  backups?: Awaited<ReturnType<typeof backupView>>;
  sleeping: boolean;
  compute: {
    cu: number;
    version: number;
    range?: { min: number; max: number };
    waiting: boolean;
    sizes: { cu: number; maxima: number[] }[];
  };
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

type DatabaseProps = { target: Target; refresh: () => Promise<void> };

function SizePicker({
  label,
  items,
  selected,
  onChange,
  busy,
}: {
  label: string;
  items: number[];
  selected: number | undefined;
  onChange: (cu: number) => void;
  busy: boolean;
}) {
  return (
    <label className="grid min-w-0 gap-1">
      {label}
      <select
        className="h-11 w-full min-w-0 rounded-lg border border-input bg-card px-3 text-base md:text-sm"
        disabled={busy || !items.length}
        value={selected ?? ""}
        onChange={(event) => onChange(Number(event.target.value))}
      >
        {items.map((cu) => (
          <option key={cu} value={cu}>
            {cu} CU · {cu * 4} GB
          </option>
        ))}
      </select>
    </label>
  );
}

function ComputeSettings({
  target,
  compute,
  refresh,
}: DatabaseProps & { compute: Policy["compute"] }) {
  const { range, sizes, cu } = compute;
  const minima = sizes.filter((item) => item.maxima.length > 0);
  const [automatic, setAutomatic] = useState(!!range);
  const [min, setMin] = useState(
    range?.min ?? minima.find((item) => item.cu === cu)?.cu ?? minima[0]?.cu,
  );
  const maxima = minima.find((item) => item.cu === min)?.maxima ?? [];
  const [maximum, setMaximum] = useState(range?.max);
  const max = maximum && maxima.includes(maximum) ? maximum : maxima[0];
  const [size, setSize] = useState(compute.cu);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const changed = automatic
    ? min && max && (min !== range?.min || max !== range?.max)
    : !!range || size !== cu;
  async function save() {
    setBusy(true);
    setError("");
    try {
      await request(target, {
        action: "resize",
        version: compute.version,
        choice: automatic ? { range: { min, max } } : { cu: size },
      });
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message === "409"
          ? "Not enough capacity or compute allowance. Try a smaller size."
          : "Size unavailable. Check the current settings and try again.",
      );
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  return (
    <details className="min-w-0 border-t pt-2">
      <summary className="cursor-pointer font-medium">
        {range
          ? `Autoscale · ${range.min}–${range.max} CU`
          : `Fixed · ${cu} CU`}
      </summary>
      <div className="mt-2 grid gap-2">
        {compute.waiting && (
          <p className="text-xs text-muted-foreground">
            Checking capacity for a size change.
          </p>
        )}
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={automatic}
            disabled={busy || (!range && !minima.length)}
            onChange={(event) => setAutomatic(event.target.checked)}
          />
          Autoscale
        </label>
        {automatic ? (
          <div className="grid gap-2 sm:grid-cols-2">
            <SizePicker
              label="Minimum size"
              items={minima.map((item) => item.cu)}
              selected={min}
              onChange={setMin}
              busy={busy}
            />
            <SizePicker
              label="Maximum size"
              items={maxima}
              selected={max}
              onChange={setMaximum}
              busy={busy}
            />
          </div>
        ) : (
          <SizePicker
            label="Fixed size"
            items={sizes.map((item) => item.cu)}
            selected={size}
            onChange={setSize}
            busy={busy}
          />
        )}
        <p className="text-xs text-muted-foreground">
          Resizing disconnects clients and turns off external access. The
          private address stays the same.
        </p>
        {error && <p role="alert">{error}</p>}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || !changed || !sizes.length}
          onClick={() => void save()}
        >
          Apply size
        </Button>
      </div>
    </details>
  );
}

function backupSize(bytes: number) {
  if (bytes < 1000) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  const units = ["KB", "MB", "GB"];
  let amount = bytes / 1000;
  let index = 0;
  while (amount >= 1000 && index < units.length - 1) {
    amount /= 1000;
    index++;
  }
  // Don't round the available space up to the next billing unit.
  return `${Math.floor(amount * 100) / 100} ${units[index]}`;
}

function HistorySettings({
  history,
  busy,
  submit,
  selectTime,
  canRestore,
}: {
  selectTime: (instant: number | undefined) => void;
  canRestore: boolean;
  history: NonNullable<Policy["backups"]>["history"];
  busy: boolean;
  submit: (command: object) => Promise<void>;
}) {
  const [days, setDays] = useState(String(history.days ?? ""));
  const value = Number(days);
  const { range, checked } = history;
  const [time, setTime] = useState<string>();
  const utc = (ms: number) => new Date(ms).toISOString().slice(0, -1);
  const selection = time ?? (range ? utc(range.through) : "");
  const instant = Date.parse(selection + "Z");
  const canSelectTime =
    history.editable &&
    !busy &&
    !history.pending &&
    range &&
    instant >= range.from &&
    instant <= range.through;

  function changeTime(value: string) {
    setTime(value);
    selectTime(undefined);
  }

  return (
    <div className="grid gap-2">
      <p className="font-medium">Recovery history</p>
      {history.gap && (
        <p role="alert">Gap in history. Check the available times.</p>
      )}
      {history.failure === "key" && (
        <p role="alert">Recovery key unavailable. History is paused.</p>
      )}
      {(history.failure === "space" || history.failure === "archive") && (
        <p role="alert">
          {history.failure === "space"
            ? "History paused. Backup storage is full."
            : "History archive delayed. Newer changes may be missing."}
        </p>
      )}
      {range ? (
        <>
          <p className="text-xs text-muted-foreground break-words">
            {utc(range.from).replace("T", " ")} to{" "}
            {utc(range.through).replace("T", " ")} UTC
          </p>
          {range.limited && <p>The change limit shortened this window.</p>}
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-0 grid gap-1">
              Recovery time (UTC)
              <Input
                type="datetime-local"
                step="0.001"
                min={utc(range.from)}
                max={utc(range.through)}
                value={selection}
                onChange={(e) => changeTime(e.target.value)}
              />
            </label>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!canSelectTime}
              onClick={() => {
                changeTime(selection);
                void submit({ action: "check-time", instant });
              }}
            >
              {history.pending ? "Checking…" : "Check time"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!canSelectTime || !canRestore}
              onClick={() => {
                setTime(selection);
                selectTime(instant);
              }}
            >
              Restore to time
            </Button>
          </div>
          <div className="flex gap-3">
            <button
              className="underline"
              type="button"
              onClick={() => changeTime(utc(range.from))}
            >
              Earliest
            </button>
            <button
              className="underline"
              type="button"
              onClick={() => changeTime(utc(range.through))}
            >
              Latest
            </button>
          </div>
          {checked && (
            <p className="text-xs break-all">
              Verified · {new Date(checked).toISOString()}
            </p>
          )}
        </>
      ) : (
        <p>No verified times yet.</p>
      )}
      <p className="text-xs text-muted-foreground">
        {history.days
          ? `Up to ${history.days} ${history.days === 1 ? "day" : "days"}`
          : "Up to 6 hours or 1 GB of changes"}
      </p>
      {history.days && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2">
            History days
            <Input
              type="number"
              className="h-8 w-20"
              min={1}
              max={history.maxDays}
              value={days}
              onChange={(e) => setDays(e.target.value)}
              disabled={!history.editable || busy}
            />
          </label>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={
              busy ||
              !history.editable ||
              !Number.isInteger(value) ||
              value < 1 ||
              value > history.maxDays ||
              value === history.days
            }
            onClick={() =>
              void submit({
                action: "history",
                days: value,
                version: history.version,
              })
            }
          >
            Save history
          </Button>
        </div>
      )}
    </div>
  );
}

function Backups({
  target,
  data,
  refresh,
}: {
  target: Target;
  data: NonNullable<Policy["backups"]>;
  refresh: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string | number>();
  const confirmation = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (selected !== undefined) confirmation.current?.focus();
  }, [selected]);

  const canRestore = data.canCheck && !data.history.pending;
  const point = data.points.find(
    (item) => item.id === selected && item.state === "verified",
  );
  const range = data.history.range;
  const instant =
    typeof selected === "number" &&
    range &&
    selected >= range.from &&
    selected <= range.through
      ? selected
      : undefined;
  const restoreTime = instant ?? point?.createdAt;
  const free = Math.max(0, data.limit - data.bytes);
  const pending = data.points.some((point) =>
    ["queued", "writing", "checking"].includes(point.state),
  );
  let status = data.points.length ? "Verified" : "Waiting";
  if (pending) status = "In progress";
  if (data.failure || data.history.failure || data.history.gap) {
    status = "Needs attention";
  }

  async function submit(command: object) {
    setBusy(true);
    setError("");
    try {
      await request(target, command);
    } catch (cause) {
      const restoring =
        "action" in command &&
        (command.action === "restore" || command.action === "restore-time");
      if (
        restoring &&
        cause instanceof Error &&
        ["404", "409"].includes(cause.message)
      ) {
        setError("Restore point unavailable. Check the latest backups.");
      } else if (restoring) {
        setError(
          "Restore reply unavailable. Check the database status before retrying.",
        );
      } else {
        setError("Check the latest backup status and try again.");
      }
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  return (
    <details className="min-w-0 border-t pt-2">
      <summary className="cursor-pointer font-medium">
        Backups · {status}
      </summary>
      <div className="mt-2 grid min-w-0 gap-2">
        {data.failure && (
          <p role="alert">
            {data.failure === "space"
              ? "Backup space full. New backups may fail."
              : "Backup check failed. Only verified copies are available."}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {data.snapshots} of {data.slots} snapshots
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || !data.canSnapshot}
            onClick={() =>
              void submit({
                action: "snapshot",
                submissionId: crypto.randomUUID(),
              })
            }
          >
            Create snapshot
          </Button>
        </div>
        {error && <p role="alert">{error}</p>}
        {restoreTime && (
          <div className="grid gap-2 border-t pt-2">
            <p ref={confirmation} tabIndex={-1} className="text-xs">
              {point
                ? point.kind === "manual"
                  ? "Restore the snapshot requested"
                  : "Restore the backup requested"
                : "Restore to"}{" "}
              {new Date(restoreTime)
                .toISOString()
                .replace("T", " ")
                .slice(0, -1)}{" "}
              UTC? Connections will close and external access will turn off. The
              new disk keeps the same size and password. Both disks count toward
              storage.
            </p>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                disabled={busy || !canRestore}
                onClick={async () => {
                  const submissionId = crypto.randomUUID();
                  await submit(
                    instant !== undefined
                      ? { action: "restore-time", instant, submissionId }
                      : {
                          action: "restore",
                          backupId: point?.id,
                          submissionId,
                        },
                  );
                  setSelected(undefined);
                }}
              >
                Confirm restore
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setSelected(undefined)}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}
        <HistorySettings
          key={`${data.history.version}-${data.history.maxDays}`}
          history={data.history}
          selectTime={setSelected}
          canRestore={canRestore}
          busy={busy}
          submit={submit}
        />
        <p className="text-xs text-muted-foreground">
          Encrypted backups every{" "}
          {data.intervalHours === 1 ? "hour" : data.intervalHours + " hours"}{" "}
          while running. Kept for {data.days} days or longer for recovery.
        </p>
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">
            Backup storage · {backupSize(free)} free
          </summary>
          <p className="mt-1">
            {data.bytes.toLocaleString("en-US")} of{" "}
            {data.limit.toLocaleString("en-US")} bytes used across your account.
          </p>
        </details>
        <ul className="grid max-h-52 gap-2 overflow-auto">
          {data.points.map((point) => (
            <li key={point.id} className="border-t pt-2">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span>
                  {point.kind === "manual" ? "Snapshot" : "Automatic"} ·{" "}
                  {point.state === "verified"
                    ? "Verified"
                    : point.state === "unavailable"
                      ? "Unavailable"
                      : point.state === "checking"
                        ? "Checking"
                        : "Creating"}
                </span>
                {point.state === "verified" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy || !canRestore}
                    onClick={() => setSelected(point.id)}
                  >
                    {point.kind === "manual"
                      ? "Restore snapshot"
                      : "Restore backup"}
                  </Button>
                )}
                {point.verifiedAt && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy || !data.canCheck}
                    onClick={() =>
                      void submit({ action: "verify", backupId: point.id })
                    }
                  >
                    Check backup
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {new Date(point.createdAt).toLocaleString()}
                {point.bytes > 0 && ` · ${backupSize(point.bytes)}`}
              </p>
              {point.state === "verified" && point.verifiedAt && (
                <p className="text-xs text-muted-foreground">
                  Checked {new Date(point.verifiedAt).toLocaleString()} · Keep
                  through {new Date(point.expiresAt).toLocaleDateString()}
                </p>
              )}
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}

function EngineUpgrade({
  target,
  upgrade,
  backupId,
  refresh,
}: DatabaseProps & { upgrade: PostgresUpgrade; backupId: string }) {
  const [submissionId, setSubmissionId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const confirmation = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (submissionId) confirmation.current?.focus();
  }, [submissionId]);

  async function confirm() {
    setBusy(true);
    try {
      await request(target, {
        action: "upgrade",
        submissionId,
        backupId,
        upgrade,
      });
    } catch {
      setFailed(true);
    } finally {
      setSubmissionId(undefined);
      await refresh();
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-2 border-t pt-2">
      {submissionId ? (
        <>
          <p className="text-xs" tabIndex={-1} ref={confirmation}>
            Upgrade PostgreSQL {upgrade.from.version} to {upgrade.to.version}?
            Connections will close and unfinished transactions will roll back.
            We’ll back up committed data and turn off external access. Both
            disks count toward storage.
          </p>
          <details className="min-w-0 text-xs text-muted-foreground">
            <summary className="cursor-pointer">Engine images</summary>
            <dl className="mt-2 grid gap-1">
              {[upgrade.from, upgrade.to].map((engine) => (
                <div key={engine.version}>
                  <dt>PostgreSQL {engine.version}</dt>
                  <dd className="break-all font-mono">{engine.image}</dd>
                </div>
              ))}
            </dl>
          </details>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => void confirm()}
            >
              Confirm upgrade
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setSubmissionId(undefined)}
            >
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => {
            setFailed(false);
            setSubmissionId(crypto.randomUUID());
          }}
        >
          Upgrade to {upgrade.to.version}
        </Button>
      )}
      {failed && (
        <p role="alert">Check the latest database status before retrying.</p>
      )}
    </div>
  );
}

function DatabaseStatus({ target, refresh }: DatabaseProps) {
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
  const point =
    policy.backups?.canCheck &&
    policy.backups.bytes < policy.backups.limit &&
    !policy.backups.history.pending
      ? policy.backups.points.find((item) => item.state === "verified")
      : undefined;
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
          {policy.upgrade && point && (
            <EngineUpgrade
              key={JSON.stringify([policy.upgrade, point.id])}
              target={target}
              upgrade={policy.upgrade}
              backupId={point.id}
              refresh={async () => {
                await refresh();
                await refetch();
              }}
            />
          )}
          <Storage {...policy.storage} />
          <ComputeSettings
            key={`size-${policy.compute.version}`}
            target={target}
            compute={policy.compute}
            refresh={async () => {
              await refresh();
              await refetch();
            }}
          />
          <IdleSettings
            key={policy.idle.version}
            target={target}
            idle={policy.idle}
            refresh={refetch}
          />
        </>
      )}
      {policy.backups && (
        <Backups target={target} data={policy.backups} refresh={refetch} />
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
            when you stop or resize the database.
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

export function PostgresSettings({ target, refresh }: DatabaseProps) {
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
      <DatabaseStatus target={target} refresh={refresh} />
      {failed && (
        <p role="alert">Password unavailable. Check the database status.</p>
      )}
    </div>
  );
}
