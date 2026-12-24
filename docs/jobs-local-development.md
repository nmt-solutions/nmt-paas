# Run Jobs locally

## Approved acceptance boundaries for Story 49, issue #87

- Chromium drives the author's local development page, runs an ordinary
  exported task and reloads during a wait. The visible run identity,
  progress and result verify continuity across fresh handler processes.
  This cannot establish durable recovery after closing the development tool.
- The Jobs SDK and development command exercise discovery, JSON limits,
  credential separation and observable file and loopback network access
  with synthetic modules. These checks cannot establish VM containment.
- The production Jobs HTTP route in the disposable console and the loopback
  development API exercise denial in both directions. They cannot establish
  hosted credentials, real workload isolation or public readiness.

## Try a checkpoint

Use a private development machine, Node 26 with network permission controls
and a service with `@nmt/jobs` installed. Use your own trusted source and
dependencies. Keep credentials, personal data and production connections out
of the project and test inputs.

Save this example as `tasks/report.ts` in the service root. The
[usual discovery rules](jobs-task-setup.md#automatic-discovery-contract)
apply to JavaScript and erasable TypeScript. No registration step is needed.

```ts
import { task, type TaskContext } from "@nmt/jobs";

export const report = task({
  id: "report",
  run(
    input: { name: string },
    { checkpoint, waitFor }: TaskContext<{ page: number }>,
  ) {
    if (checkpoint === undefined) {
      return waitFor(3, { page: 2 });
    }
    return { name: input.name, page: checkpoint.page };
  },
});
```

From the service root, start the installed SDK command.

```sh
npm exec --offline -- nmt-jobs-dev
```

1. Open the printed loopback address. Compare the short code on the
   **Local development** page with the terminal. Press Enter in the terminal
   only if both match. If another tab paired first, restart the command.
2. Choose **report**, enter `{"name":"Asha"}` and choose **Run locally**.
   **Waiting** shows the planned restart time. Reload the same tab to check
   the run while the command stays open.
3. Expect **Succeeded**, two attempts, one checkpoint and
   `{"name":"Asha","page":2}`. A fresh process restarted the same export
   with the original input and saved JSON. No JavaScript stack was retained.
4. Enter `q` in the terminal to stop, then close the tab. Restart the command
   after editing source or dependencies.

## Scope and limits

The CLI takes a temporary copy of JS, TS and package metadata in the service
and installed runtime dependencies. It skips hidden files, workspace links
and arbitrary data files. Use regular npm packages with JS entry points.
Linked packages, native addons and dependencies that need additional assets
or network access may fail. The SDK runs its regular discovery and task guest
entry points in separate Node processes with empty application environments,
restricted file access and no network permission. Only the guest response file
is writable. Task logs and exception text are discarded. Check imports, the
handler and [JSON checkpoint rules](task-checkpoints.md) if a task fails.

The local page binds to `127.0.0.1` on a new port. Its API checks the exact
host, origin and terminal-approved tab credential. The tab stores a random
development credential in session storage. The terminal shows only a short
fingerprint. Production keys cannot pair or submit here. The SDK's production
trigger requires a production key. The local runner has no production fallback.

One run can be active at a time. The latest run, identified by `local_`,
survives reloads until replaced or the command exits. Local development uses
the Free limits of 256,000 input bytes, 64,000 checkpoint bytes, 1,000,000
result bytes, 100 waits, 900 seconds per attempt and seven days per run.
A shorter declared timeout applies. The command removes temporary files on
normal shutdown. Forced termination can leave the private temporary directory
behind. No local state is promoted or recovered on restart.

This is a tool for trusted code. Node permissions cannot contain hostile code.
Keep the terminal and browser private. There is no local secret injection,
production release, automatic retry, hook dispatch, hosted capacity allocation
or billing. The tool provides no evidence for public workload activation.

## Disposable verification

Use local Chrome or Chromium and the [console fixture](console-status-and-logs.md).
Run these commands at the repository root.

```sh
npm test --workspace @nmt/jobs
npm run build --workspace @repo/api-sdk --workspace @repo/database --workspace @repo/redis --workspace @repo/queues
cd apps/web
npx playwright test test/console/jobs-local.spec.ts test/console/task-submission.spec.ts --workers=1 --output=.next/local-jobs
```
