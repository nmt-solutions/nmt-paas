# Developer task setup and discovery

Approved: **2026-11-10**. This document records the agreed developer experience
for implementation. The examples describe the intended public SDK contract.

The required setup is **one exported task module, one Jobs service, and one
trigger call**. Additional tasks only need another exported task definition.
Developers must not maintain an NMT task list, manifest, registration file, or
additional task configuration file.

## Write a task

Create `tasks/greet.ts` relative to the selected job-service root:

```ts
import { task } from "@nmt/jobs";

export const greet = task({
  id: "greet",

  run: async ({ name }: { name: string }) => {
    return {
      message: `Hello, ${name}!`,
    };
  },
});
```

Ordinary JavaScript task modules work too. Customer task implementations do not
require Effect or NMT's internal coding conventions. First-party SDK internals
still follow the platform's Effect policy.

## Connect the Jobs service once

In the NMT console:

1. Add a Jobs service to a project.
2. Select its repository, production branch, and service root. The repository
   root is the default; a monorepo service uses its own selected root.
3. NMT discovers the exported tasks automatically.
4. Select the task's hardware profile, with the Free profile as the default.
5. Use the existing Apply flow to create the immutable release. Subsequent
   deployed-branch pushes automatically request new releases within allowance.

Configure secrets and authorized consumers in the service settings when needed.
No per-task publish ceremony, configuration file, or explicit registration step
is added to this flow.

## Trigger the task

The calling backend configures a credential scoped to this job service once,
using server-side secret configuration. The trigger uses that authenticated
service context; the credential is not a task payload or a browser secret.

```ts
import { tasks } from "@nmt/jobs";

const run = await tasks.trigger("greet", {
  name: "Asha",
});

console.log(run.id);
```

The call returns the durably accepted run identity. The console shows its
status, logs, and result:

```json
{
  "message": "Hello, Asha!"
}
```

## Automatic discovery contract

- Recursively discover supported TypeScript/JavaScript task modules under
  `<selected-service-root>/tasks/**`, including nested folders.
- Register only exported SDK `task({...})` definitions. Helper functions and
  ordinary exports are not runnable tasks.
- Keep discovery scoped to the selected job service. Other monorepo app/service
  roots are not searched for tasks.
- Exclude dependencies, version-control metadata, and generated build output;
  in particular, do not search `node_modules` or `.git`.
- Task imports may reference authorized helper modules; importing a dependency
  does not widen the task-discovery directory.
- Reject duplicate task IDs within the job-service release with a clear build
  error identifying the conflicting modules. Never silently overwrite a task.
- Discover and package tasks automatically during the isolated release build.
  NMT may generate its own release metadata; developers do not author it.
- Do not invoke task run handlers to discover tasks. Any customer module
  evaluation needed for discovery stays inside the isolated build environment,
  with its build-scoped authority, rather than the management process.

## Defaults and existing platform rules

NMT supplies bounded execution, an isolated runtime, execution history, and
**automatic retries disabled**. The Free task profile is 0.5 vCPU, 256 MB workload
RAM, and 256 MB scratch; platform/VM overhead is reserved separately. Each task
keeps its independently selected hardware and consumes the account's shared
CU-hour allowance while running.

Schedules, retry-safe policies, checkpoints, and resource overrides are optional
features, never prerequisites for defining the first task. They retain the
platform's existing authorization, admission, deadline, and serialization rules.

Release pinning, idempotent acceptance, compatibility holds, and explicit
compatibility review still apply. A simpler setup must not bypass those rules
or require developers to rewrite ordinary customer JS/TS into Effect programs.

## Implementation acceptance

Use UI end-to-end journeys as the primary acceptance boundary, with supporting
SDK/build tests:

- A service with only an exported `tasks/greet.ts` and normal dependencies is
  discovered, released, triggered, and observed without an NMT configuration or
  registration file.
- Nested task modules and ordinary JavaScript modules are discovered; helpers,
  dependency/build folders, and another monorepo service's tasks are excluded.
- Duplicate IDs fail the release build visibly and preserve the previous
  successful release.
- Discovery never runs task handlers or imports customer modules into trusted
  management processes.
- The default task runs with its selected hardware, shared account allowance,
  scoped authority, and retries disabled. Optional features remain optional.

This contract supplements the [platform Jobs plan](./platform-extension.md#16-durable-job-execution)
and [first-release specification](./specs/first-release-platform.md).
