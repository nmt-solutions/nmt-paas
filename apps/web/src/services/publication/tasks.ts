import "server-only";
import * as Schema from "effect/Schema";
import type { report } from "@nmt/jobs/contract";
import type { ServiceHardware, TaskRegistration } from "@repo/database/schema";
import { planTerms } from "../platform-catalog";
import { hardwareChoices } from "../hardware-profiles";
import evidence from "../../config/hardware-evidence.json";

export type JobBuild = {
  modules: string[];
  plan: string;
  hardware: ServiceHardware;
};

export class TaskProblem extends Schema.TaggedError<TaskProblem>()(
  "TaskProblem",
  {
    message: Schema.String,
  },
) {}

const advice = {
  id: "Use a task ID of up to 128 letters, digits, dots, dashes or underscores. Start with a letter or digit.",
  exportName:
    "Use a default export or a short name like sendMail. The task ID can still contain dashes.",
  handler: "Provide a run function.",
  hook: "Give each hook a run function. Only retry safe hooks, up to twice.",
  resources: "Check the profile, scratch bytes and timeout in seconds.",
  retry:
    "Set retry.safe to true and provide an integer maxAdditionalAttempts from 0 to 10.",
  serialization: "Use JSON for task data.",
  options:
    "Check task options. Use id, run, resources, retry, onFailure, onCancel and serialization.",
  import: "Check imports and dependencies. Export a task from @nmt/jobs.",
};

function invalid(message: string): never {
  throw new TaskProblem({ message });
}

// Treat every guest value as untrusted. The guest cannot grant itself
// hardware, change catalog limits or nominate another service's source.
export function registerTasks(
  job: JobBuild,
  discovery: typeof report.Type | undefined,
  rootDirectory: string,
): TaskRegistration {
  const modules = new Set(job.modules);
  const unexpected =
    "Check the task exports and rebuild from the selected source.";
  if (!discovery) invalid(unexpected);
  if ("error" in discovery) {
    if (!modules.has(discovery.module)) invalid(unexpected);
    invalid(`${discovery.module} · ${advice[discovery.error]}`);
  }
  const terms = planTerms(job.plan);
  const choices = hardwareChoices(terms, "job", evidence);
  if (!discovery.tasks.length)
    invalid(
      "Export a task from @nmt/jobs in the tasks folder under the selected source root.",
    );
  const limit = terms.maxTaskDefinitionsPerJobService;
  if (discovery.tasks.length > limit)
    invalid(`This plan allows ${limit} tasks per job service.`);
  const ids = new Map<string, string>();
  const exports = new Set<string>();
  const tasks = discovery.tasks.map((task) => {
    const { module, exportName, id, resources, serialization } = task;
    const location = module + "#" + exportName;
    if (!modules.has(module) || exports.has(location)) invalid(unexpected);
    exports.add(location);
    const previous = ids.get(id);
    if (previous)
      invalid(
        `Duplicate task ID “${id}” in ${previous} and ${location}. Rename one task.`,
      );
    ids.set(id, location);
    const profile = resources?.profileId ?? job.hardware.profileId;
    const scratch = resources?.scratchBytes ?? job.hardware.storageBytes;
    const hardware = choices.find(
      (size) => size.profileId === profile && size.storageBytes === scratch,
    );
    const timeoutSeconds =
      resources?.timeoutSeconds ?? terms.maxTaskAttemptSeconds;
    if (!hardware)
      invalid(
        `${module} · Choose available hardware and scratch space for ${id}.`,
      );
    if (timeoutSeconds > terms.maxTaskAttemptSeconds) {
      invalid(
        `${module} · Limit ${id} to ${terms.maxTaskAttemptSeconds} seconds or less.`,
      );
    }
    if (
      task.retry &&
      task.retry.maxAdditionalAttempts > terms.maxAdditionalRetryAttempts
    ) {
      invalid(
        `${module} · This plan allows up to ${terms.maxAdditionalRetryAttempts} retries for ${id}.`,
      );
    }
    for (const hook of [task.onFailure, task.onCancel]) {
      if (
        hook?.retry &&
        hook.retry.maxAdditionalAttempts >= terms.maxHookAttempts
      )
        invalid(
          `${module} · This plan allows ${terms.maxHookAttempts} ${terms.maxHookAttempts === 1 ? "attempt" : "attempts"} per hook for ${id}.`,
        );
    }
    return {
      module,
      exportName,
      id,
      serialization,
      hardware,
      timeoutSeconds,
      retries: task.retry ?? (0 as const),
      ...(task.onFailure && { onFailure: task.onFailure }),
      ...(task.onCancel && { onCancel: task.onCancel }),
    };
  });
  return {
    rootDirectory,
    tasks,
    maxPayloadBytes: terms.maxPayloadBytes,
    maxResultBytes: terms.maxResultBytes,
    maxCheckpointBytes: terms.maxCheckpointBytes,
  };
}
