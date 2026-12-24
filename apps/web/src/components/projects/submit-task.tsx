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
      setMessage("Accepted run " + run.id);
      await refresh();
    } catch {
      setMessage("Couldn’t confirm. Retry with the same key.");
    } finally {
      setPending(false);
    }
  }

  if (key === null) {
    return (
      <Button
        size="sm"
        variant="outline"
        className="justify-self-start"
        aria-label={`Run ${taskId}`}
        onClick={() => setKey(crypto.randomUUID())}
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
          onChange={(event) => {
            setPayload(event.target.value);
            setMessage("");
          }}
        />
      </label>
      <label className="grid gap-1">
        Idempotency key
        <input
          className="min-w-0 rounded-lg border bg-background p-2 font-mono text-xs"
          maxLength={128}
          value={key}
          onChange={(event) => {
            setKey(event.target.value);
            setMessage("");
          }}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!key} onClick={submit}>
          {pending ? "Submitting…" : "Submit run"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setKey(crypto.randomUUID());
            setMessage("");
          }}
        >
          New key
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setKey(null);
            setPayload("{}");
            setMessage("");
          }}
        >
          Close
        </Button>
      </div>
      {message && <p aria-live="polite">{message}</p>}
    </fieldset>
  );
}
