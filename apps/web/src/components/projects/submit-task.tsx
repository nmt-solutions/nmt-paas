import { useState } from "react";
import { Button } from "@/components/ui/button";

export function SubmitTask({
  taskId,
  target,
  refresh,
}: {
  taskId: string;
  target: { projectId: number; serviceId: string; environmentId: string };
  refresh: () => Promise<unknown>;
}) {
  const [key, setKey] = useState<string | null>(null);
  const [payload, setPayload] = useState("{}");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [acceptedId, setAcceptedId] = useState<string | null>(null);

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

    setPending(true);
    setMessage("");
    try {
      const response = await fetch("/api/jobs/runs", {
        method: "POST",
        signal: AbortSignal.timeout(15_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          serviceId,
          environmentId,
          taskId,
          idempotencyKey: key,
          payload: value,
        }),
      });
      const run = await response.json();
      if (!response.ok) {
        setMessage(run.message);
        return;
      }
      setAcceptedId(run.id);
    } catch {
      setMessage("Couldn’t confirm. Submit again to check this run.");
      return;
    } finally {
      setPending(false);
    }

    // A failed list refresh does not undo the accepted receipt.
    await refresh().catch(() => setMessage("Reopen to refresh recent runs."));
  }

  if (key === null) {
    return (
      <Button
        size="sm"
        variant="outline"
        className="justify-self-start"
        aria-label={`Run ${taskId}`}
        onClick={() => prepareRun(crypto.randomUUID())}
      >
        Run
      </Button>
    );
  }

  return (
    <fieldset disabled={pending} className="grid min-w-0 gap-2 py-2">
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
      <div aria-live="polite" className="empty:hidden">
        {acceptedId && (
          <p>
            Accepted run <code>{acceptedId}</code>
          </p>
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
            {pending ? "Submitting…" : "Submit run"}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            prepareRun(null);
            setPayload("{}");
          }}
        >
          Close
        </Button>
      </div>
    </fieldset>
  );
}
