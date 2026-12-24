import { useMutation } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@/trpc/routers/_app";
import { useTRPC } from "@/trpc/client";
import type { ServiceHardware } from "@repo/database/schema";
import { selectStyle, sizeLabel } from "./hardware-settings";

type Registration = NonNullable<
  inferRouterOutputs<AppRouter>["project"]["releaseStatus"]["registration"]
>;

type Consumer = Registration["consumers"][number];

function distinguishConsumer(consumer: Consumer, consumers: Consumer[]) {
  const matches = consumers.filter(
    (other) => other.name.toLowerCase() === consumer.name.toLowerCase(),
  );
  if (matches.length < 2) return;
  const type = consumer.kind === "backend" ? "Backend" : "Job service";
  const sameKind = matches.some(
    (other) => other.id !== consumer.id && other.kind === consumer.kind,
  );
  return sameKind ? `${type} · ${consumer.id}` : type;
}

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
  const revokeOnly = target && registration.revokeOnly;
  return (
    <section
      aria-label="Registered tasks"
      className="grid min-w-0 gap-3 border-t pt-3 wrap-anywhere"
    >
      <h3 className="font-medium">
        {tasks.length} {tasks.length === 1 ? "task" : "tasks"} in version{" "}
        {registration.version}
      </h3>
      {tasks.map((task) => {
        const selected = choices.findIndex(
          (choice) =>
            choice.profileId === task.hardware.profileId &&
            choice.storageBytes === task.hardware.storageBytes &&
            choice.catalogVersion === task.hardware.catalogVersion,
        );
        return (
          <div key={task.id} className="grid min-w-0 gap-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="min-w-0 font-medium">{task.id}</span>
              <span className="text-xs text-muted-foreground">
                {task.timeoutSeconds} seconds
              </span>
            </div>
            {target &&
            !revokeOnly &&
            (choices.length > 1 || selected === -1) ? (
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
              <span className="text-muted-foreground">
                {label(task.hardware)}
              </span>
            )}
          </div>
        );
      })}
      {(target || consumers.length > 0) && (
        <fieldset
          disabled={!target || change.isPending}
          className="grid min-w-0 gap-1"
        >
          <legend className="mb-1 font-medium">Allow calls from</legend>
          {!consumers.length && (
            <p className="text-muted-foreground">
              No other backend or job service in this project.
            </p>
          )}
          {consumers.map((consumer) => {
            const detail = distinguishConsumer(consumer, consumers);
            return (
              <label
                key={consumer.id}
                className="flex min-h-9 min-w-0 cursor-pointer items-center gap-2"
              >
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-primary"
                  checked={consumer.enabled}
                  disabled={!!revokeOnly && !consumer.enabled}
                  onChange={(event) =>
                    target &&
                    change.mutate({
                      ...target,
                      consumerId: consumer.id,
                      enabled: event.target.checked,
                    })
                  }
                />
                <span className="min-w-0">
                  {consumer.name}
                  {detail && (
                    <span className="text-xs text-muted-foreground">
                      {" "}
                      {detail}
                    </span>
                  )}
                </span>
              </label>
            );
          })}
          {change.isError && <p role="alert">{change.error.message}</p>}
        </fieldset>
      )}
      {revokeOnly ? (
        <p className="text-muted-foreground">
          You can remove access now. Publish the new version to grant access or
          change hardware.
        </p>
      ) : (
        !target && (
          <p className="text-muted-foreground">
            Build the current source to edit task settings.
          </p>
        )
      )}
      <details className="min-w-0 text-xs text-muted-foreground">
        <summary className="cursor-pointer">Source and limits</summary>
        <div className="mt-2 grid gap-2">
          <p>
            {registration.repository} · {registration.branch} ·{" "}
            {registration.rootDirectory || "/"} ·{" "}
            <code>{registration.commit}</code>
          </p>
          <span>
            Release ID <code>{registration.releaseId}</code>
          </span>
          <span>
            Source archive <code>{registration.archive}</code>
          </span>
          <span>
            Image <code>{registration.image}</code>
          </span>
          <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-1">
            {tasks.map((task) => (
              <div key={task.id} className="col-span-2 grid grid-cols-subgrid">
                <dt>{task.id}</dt>
                <dd>
                  <code>
                    {task.module}#{task.exportName}
                  </code>
                </dd>
              </div>
            ))}
          </dl>
          <p>Retries off</p>
          <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 tabular-nums">
            <dt>JSON input</dt>
            <dd>{maxPayloadBytes.toLocaleString("en-US")} bytes</dd>
            <dt>Result</dt>
            <dd>{maxResultBytes.toLocaleString("en-US")} bytes</dd>
            <dt>Checkpoint</dt>
            <dd>{maxCheckpointBytes.toLocaleString("en-US")} bytes</dd>
          </dl>
        </div>
      </details>
    </section>
  );
}
