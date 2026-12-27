import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";

export function SubmitTask({
  taskId,
  target,
  schedule,
  refresh,
}: {
  taskId: string;
  target: {
    projectId: number;
    serviceId: string;
    environmentId: string;
    registrationId: string;
  };
  schedule: { minimumMinutes: number; limit: number } | null;
  refresh: () => Promise<unknown>;
}) {
  const [key, setKey] = useState<string | null>(null);
  const [minutes, setMinutes] = useState<string | null>(null);
  const [payload, setPayload] = useState("{}");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [acceptedId, setAcceptedId] = useState<string | null>(null);
  const scheduling = minutes !== null;
  const submitLabel = scheduling ? "Save schedule" : "Submit run";
  const pendingLabel = scheduling ? "Saving…" : "Submitting…";

  function prepareRun(nextKey: string | null) {
    setKey(nextKey);
    setAcceptedId(null);
    setMessage("");
  }

  async function submit() {
    const { projectId, serviceId, environmentId } = target;
    let value: unknown;
    try {
      // JSON.stringify would silently replace an overflowing number with null.
      value = JSON.parse(payload, (_, field: unknown) => {
        if (
          typeof field === "number" &&
          (!Number.isFinite(field) || Object.is(field, -0))
        ) {
          throw new Error("Use a JSON number that round-trips.");
        }
        return field;
      });
    } catch {
      setMessage("Enter valid JSON.");
      return;
    }

    const intervalMinutes = Number(minutes);
    if (scheduling) {
      if (!schedule) {
        setMessage("Scheduling is unavailable.");
        return;
      }
      if (
        !Number.isInteger(intervalMinutes) ||
        intervalMinutes < schedule.minimumMinutes
      ) {
        setMessage(
          `Use a whole number of minutes, at least ${schedule.minimumMinutes}.`,
        );
        return;
      }
    }

    const request = scheduling
      ? {
          requestId: key,
          registrationId: target.registrationId,
          intervalMinutes,
        }
      : { idempotencyKey: key };
    setPending(true);
    setMessage("");
    try {
      const response = await fetch(
        scheduling ? "/api/jobs/schedules" : "/api/jobs/runs",
        {
          method: "POST",
          signal: AbortSignal.timeout(15_000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            serviceId,
            environmentId,
            taskId,
            ...request,
            payload: value,
          }),
        },
      );
      const receipt = await response.json();
      if (!response.ok) {
        setMessage(receipt.message);
        return;
      }
      if (scheduling) {
        setMinutes(null);
        prepareRun(null);
        setPayload("{}");
      } else {
        setAcceptedId(receipt.id);
        if (receipt.expired) setMessage("Run data expired");
      }
    } catch {
      setMessage(
        scheduling
          ? "Couldn’t confirm. Save again to check this schedule."
          : "Couldn’t confirm. Submit again to check this run.",
      );
      return;
    } finally {
      setPending(false);
    }

    // A failed list refresh does not undo the accepted receipt.
    await refresh().catch(() => setMessage("Reopen to refresh recent runs."));
  }

  if (key === null) {
    return (
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          className="justify-self-start"
          aria-label={`Run ${taskId}`}
          onClick={() => prepareRun(crypto.randomUUID())}
        >
          Run
        </Button>
        {schedule && (
          <Button
            size="sm"
            variant="outline"
            aria-label={`Schedule ${taskId}`}
            onClick={() => {
              setMinutes(String(schedule.minimumMinutes));
              prepareRun(crypto.randomUUID());
            }}
          >
            Schedule
          </Button>
        )}
      </div>
    );
  }

  return (
    <fieldset disabled={pending} className="grid min-w-0 gap-2 py-2">
      {scheduling && schedule && (
        <>
          <label className="flex flex-wrap items-center gap-2">
            Every (minutes)
            <input
              type="number"
              min={schedule.minimumMinutes}
              step={1}
              className="w-24 rounded-lg border bg-background p-2"
              value={minutes}
              onChange={(event) => setMinutes(event.target.value)}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            Up to {schedule.limit} active schedules across your account. Missed
            runs are skipped.
          </p>
        </>
      )}
      <label className="grid gap-1">
        JSON input
        <textarea
          className="min-w-0 rounded-lg border bg-background p-2 font-mono text-sm"
          value={payload}
          readOnly={acceptedId !== null}
          onChange={(event) => {
            setPayload(event.target.value);
            setMessage("");
          }}
        />
      </label>
      {!scheduling && (
        <details className="min-w-0 text-xs text-muted-foreground">
          <summary className="cursor-pointer">Retry key</summary>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              aria-label="Key for this run"
              className="min-w-0 flex-1 rounded-lg border bg-background p-2 font-mono text-foreground"
              maxLength={128}
              value={key}
              readOnly={acceptedId !== null}
              onChange={(event) => prepareRun(event.target.value)}
            />
            {acceptedId === null && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => prepareRun(crypto.randomUUID())}
              >
                New key
              </Button>
            )}
          </div>
        </details>
      )}
      <div aria-live="polite" className="empty:hidden">
        {acceptedId && (
          <Link
            href={`/projects/runs/${acceptedId}`}
            prefetch={false}
            className="block text-primary hover:underline"
          >
            Accepted run <code>{acceptedId}</code>
          </Link>
        )}
        {message && <p>{message}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {acceptedId ? (
          <Button size="sm" onClick={() => prepareRun(crypto.randomUUID())}>
            New run
          </Button>
        ) : (
          <Button size="sm" disabled={!key} onClick={submit}>
            {pending ? pendingLabel : submitLabel}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            prepareRun(null);
            setPayload("{}");
            setMinutes(null);
          }}
        >
          Close
        </Button>
      </div>
    </fieldset>
  );
}
