import { useState } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@/trpc/routers/_app";
import { Button } from "@/components/ui/button";

export type Schedules = NonNullable<
  inferRouterOutputs<AppRouter>["project"]["releaseStatus"]["schedules"]
>;

const reasons = {
  missed: "Minute passed",
  allowance: "Compute allowance used up",
  held: "Compatibility review needed",
  task: "Check the task and source",
  queue: "Queue full",
  objects: "Storage limit reached",
  plan: "Check your plan limits",
};

export function ScheduleTime({ value }: { value: Date }) {
  const iso = value.toISOString();
  return (
    <time dateTime={iso}>
      {iso.slice(0, 10)} {iso.slice(11, 16)} UTC
    </time>
  );
}

export function ScheduleList({
  schedules,
  refresh,
}: {
  schedules: Schedules;
  refresh: () => Promise<unknown>;
}) {
  const [pending, setPending] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  async function remove(scheduleId: string) {
    setPending(scheduleId);
    setMessage("");
    try {
      const response = await fetch("/api/jobs/schedules", {
        method: "DELETE",
        signal: AbortSignal.timeout(15_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...schedules.target, scheduleId }),
      });
      if (!response.ok) throw new Error();
    } catch {
      setMessage("Couldn’t confirm removal. Check the schedule and try again.");
    } finally {
      setPending(null);
      await refresh();
    }
  }

  return (
    <div className="grid min-w-0 gap-2">
      <h4 className="font-medium">Schedules</h4>
      <ul aria-label="Schedules" className="grid gap-2">
        {schedules.items.map((schedule) => (
          <li
            key={schedule.id}
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <div className="grid gap-0.5 text-xs">
              <span>
                {schedule.taskId} ·{" "}
                {schedule.intervalMinutes === 1
                  ? "Every minute"
                  : `Every ${schedule.intervalMinutes} minutes`}
              </span>
              <span className="text-muted-foreground">
                {schedules.enabled ? (
                  <>
                    Next <ScheduleTime value={schedule.nextAt} />
                  </>
                ) : (
                  "Scheduling paused"
                )}
              </span>
              {schedule.lastSkipped && (
                <span>Skipped · {reasons[schedule.lastSkipped]}</span>
              )}
            </div>
            <Button
              variant="ghost"
              size="sm"
              disabled={pending !== null}
              aria-label={`Remove schedule for ${schedule.taskId}`}
              onClick={() => remove(schedule.id)}
            >
              {pending === schedule.id ? "Removing…" : "Remove"}
            </Button>
          </li>
        ))}
      </ul>
      {message && <p role="alert">{message}</p>}
    </div>
  );
}
