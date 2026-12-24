import { useMutation } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@/trpc/routers/_app";
import { useTRPC } from "@/trpc/client";
import type { ServiceHardware } from "@repo/database/schema";
import { selectStyle, sizeLabel } from "./hardware-settings";

type Registration = NonNullable<
  inferRouterOutputs<AppRouter>["project"]["releaseStatus"]["registration"]
>;

function label(size: ServiceHardware) {
  const scratch =
    size.storageBytes >= 1_000_000_000
      ? size.storageBytes / 1_000_000_000 + " GB"
      : size.storageBytes / 1_000_000 + " MB";
  return `${sizeLabel(size)} · ${scratch} scratch`;
}

export function JobTasks({
  registration,
  refresh,
}: {
  registration: Registration;
  refresh: () => Promise<unknown>;
}) {
  const trpc = useTRPC();
  const change = useMutation(
    trpc.project.changeTaskSettings.mutationOptions({
      onSettled: async () => {
        await refresh();
      },
    }),
  );
  const {
    tasks,
    maxPayloadBytes,
    maxResultBytes,
    maxCheckpointBytes,
    target,
    consumers,
    choices,
  } = registration;
  return (
    <section
      aria-label="Registered tasks"
      className="grid min-w-0 gap-3 border-t pt-3 wrap-anywhere"
    >
      <div>
        <div className="font-medium">
          {tasks.length} {tasks.length === 1 ? "task" : "tasks"} · Last
          successful build
        </div>
        <p className="text-xs text-muted-foreground">
          {registration.repository} · {registration.branch} ·{" "}
          {registration.rootDirectory} ·{" "}
          <code>{registration.commit.slice(0, 8)}</code>
        </p>
      </div>
      {tasks.map((task) => {
        const selected = choices.findIndex(
          (choice) =>
            choice.profileId === task.hardware.profileId &&
            choice.storageBytes === task.hardware.storageBytes &&
            choice.catalogVersion === task.hardware.catalogVersion,
        );
        return (
          <div key={task.id} className="grid min-w-0 gap-1">
            <span className="font-medium">{task.id}</span>
            <code className="text-xs text-muted-foreground">
              {task.module} · {task.exportName}
            </code>
            {target && (choices.length > 1 || selected === -1) ? (
              <select
                className={selectStyle}
                aria-label={`Hardware for ${task.id}`}
                value={selected}
                disabled={change.isPending || !choices.length}
                onChange={(event) => {
                  const choice = choices[Number(event.target.value)];
                  if (!choice) return;
                  const { profileId, catalogVersion, storageBytes } = choice;
                  change.mutate({
                    ...target,
                    taskId: task.id,
                    profileId,
                    catalogVersion,
                    storageBytes,
                  });
                }}
              >
                {selected === -1 && (
                  <option disabled value={-1}>
                    Saved size unavailable · {label(task.hardware)}
                  </option>
                )}
                {choices.map((choice, index) => (
                  <option key={index} value={index}>
                    {label(choice)}
                  </option>
                ))}
              </select>
            ) : (
              <span>{label(task.hardware)}</span>
            )}
            <span className="text-muted-foreground">
              {task.timeoutSeconds} seconds · Retries off
            </span>
          </div>
        );
      })}
      <p className="text-xs text-muted-foreground">
        JSON limits in bytes · Payload {maxPayloadBytes.toLocaleString("en-US")}{" "}
        · Result {maxResultBytes.toLocaleString("en-US")} · Checkpoint{" "}
        {maxCheckpointBytes.toLocaleString("en-US")}
      </p>
      {target ? (
        <fieldset disabled={change.isPending} className="grid gap-2">
          <legend className="mb-2 font-medium">Authorized consumers</legend>
          {!consumers.length && (
            <p className="text-muted-foreground">
              No other backend or job service in this project.
            </p>
          )}
          {consumers.map((consumer) => {
            return (
              <label key={consumer.id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={consumer.enabled}
                  onChange={(event) =>
                    change.mutate({
                      ...target,
                      consumerId: consumer.id,
                      enabled: event.target.checked,
                    })
                  }
                />
                {consumer.name}
              </label>
            );
          })}
          {change.isError && <p role="alert">{change.error.message}</p>}
        </fieldset>
      ) : (
        <p className="text-muted-foreground">
          Build the current source to edit task settings.
        </p>
      )}
    </section>
  );
}
