# Developer task setup and discovery

## Story 36 acceptance boundaries

- The authenticated console is primary. Apply a Jobs build, inspect discovered
  definitions, change hardware and consumer access, then reload. A failed build
  must explain how to fix the source and preserve the last good registration.
  This journey cannot establish isolation on a real host.
- The public SDK and guest build command exercise ordinary JS and TS exports,
  helper imports, path containment, validation and JSON byte limits. A separate
  disposable process with synthetic inputs cannot prove VM containment.
- The private build adapter checks sealed output against the selected archive
  and current catalog. The authenticated project API checks persistent owner,
  source and consumer scope, including stale changes. These checks cannot
  establish provider approval or task execution.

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

To try your own module before deployment, [run Jobs locally](jobs-local-development.md).
The development page uses test data and a separate browser session.

### Registration in Story 36

Use the service's normal dependencies and lockfile, including `@nmt/jobs`.
In **Projects**, save **Source** on the job service. In **Release**, choose
**Publish job image**. Saving source alone runs nothing. Discovery happens
during that isolated build and on verified deployed-branch builds. The build
uses the selected offline install command and runs the optional build script.
The Jobs SDK reads Node-compatible JS and erasable TypeScript modules
(`.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts`). Use imports that resolve on
the pinned Node runtime. Keep module initialization free of side effects.
Export a task directly or use a named export such as `sendMail`. CommonJS
modules can assign a task or an object of named tasks to `module.exports`.
Discovery reads the object's own enumerable values and skips getters.
Use a default export or an ASCII identifier of up to 128 characters.

IDs start with a letter or digit and can use ASCII letters, digits, dots,
underscores and dashes, up to 128 characters. A definition takes `id` and
`run`. The optional `resources` object accepts `profileId`, `scratchBytes`
and `timeoutSeconds`. The service's **Task** size supplies defaults. Without a
saved choice, the verified Free profile is used when eligible. The plan sets
the maximum attempt duration. To opt in to [safe retries](task-retries.md),
add `retry: { safe: true, maxAdditionalAttempts: 2 }` to a repeatable task.
Optional [failure and cancellation hooks](task-hooks.md) use `onFailure`
and `onCancel`. Each has its own handler and retry policy.
The only supported `serialization` is `"json"`.
The SDK's `serialize(value, maxBytes)` checks a lossless JSON round trip and
the encoded UTF-8 byte count. Registration validates the declared format and
records the plan's payload, result and checkpoint limits. Only a later
execution can validate an actual handler result.

The last successful build shows each task, its timeout and available sizes.
Open **Source and limits** for module paths, exports and JSON limits. Under
**Allow calls from**, choose which active backends and other job services in
this project's production environment may call the job service. Services with
the same name show their types and, when needed, IDs to distinguish them.
Access starts empty. No access token is issued here. Changes to a
task's size or consumer access start no work. A failed build keeps the last
successful definitions visible with their original source. You can remove
access while a newer commit on the same branch is unpublished. New grants
and size changes require a successful build of the current selection.

Verified publication and cleanup create an [immutable job release](job-releases.md).
Use [durable task submission](task-submission.md) to queue a run after
publication. Registration alone starts no run.

### Build and verification

Apply the `20261224025442_job_settings` and `20261224033354_job_releases`
migrations with the matching database package. The private source broker
enumerates the selected archive before install or build commands can add files.
Only the guest loads task modules.
The final discovery step has no secret mounts. The broker checks the report
in the measured final OCI layer against the original paths, catalog and
hardware evidence before publication. The build record binds definitions to
the owner, project, environment, service, installation, commit, source digest,
archive and image. The console uses the last matching publication and cleanup
evidence. The service keeps versioned consumer choices and task sizes separately.
Changing the repository, branch, installation or root does not transfer access.

For disposable verification, use the [console setup](console-status-and-logs.md)
and run these commands at the repository root.

```sh
npm test --workspace @nmt/jobs
npm run build --workspace @repo/api-sdk
npm run build --workspace @repo/database
npm run test:image-publication --workspace web
cd apps/web
npx playwright test test/console/jobs.spec.ts test/console/apply-releases.spec.ts test/console/automatic-releases.spec.ts --workers=1
```

The fixture runs synthetic modules in a separate Node process and feeds its
output through the real broker and disposable database. It cannot establish
Kata containment, an offline production install, registry access or hosted
GitHub access. The [private build approvals](image-publication.md) and public
workload gates remain closed.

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

Enable the backend under **Allow calls from** and issue its scoped key.
Configure `NMT_JOBS_URL` with the console origin and `NMT_JOBS_TOKEN` with
that key in server-side secret configuration. Never put the key in the
payload, browser bundle or logs.

```ts
import { tasks } from "@nmt/jobs";

const run = await tasks.trigger("greet", {
  name: "Asha",
});

console.log(run.id);
```

The call returns the durably accepted run identity. The console shows its
queue status and pinned version. Where [task execution](task-execution.md)
is enabled, open **Result** after a successful run to see the handler output.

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
