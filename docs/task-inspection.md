# Inspect a task run

## Approved acceptance boundaries for Story 50

- Chromium drives the signed-in owner's console with a disposable database,
  worker and synthetic guest. Follow a run through reload, an interrupted
  stream, recovery actions, loss of access and data expiry. Check the visible
  timeline and released hardware. This cannot prove real host isolation.
- The authenticated HTTP stream and console queries check access to the
  selected run, checkpoint, result and logs across identity changes. These
  checks cannot establish production identity provider behavior.
- PostgreSQL tests exercise acceptance, changing API dependencies, bounded
  history, retention and idempotent replay. They cannot verify browser
  reconnect or an external API's compatibility.

## Follow one run

In **Projects**, open **Release** on the job service. Choose **View run** in
**Recent runs** or **Older runs**. The address identifies one accepted run.
Reloading or opening it later keeps the same selection, even after new runs
or releases arrive.

- Check the current task and customer hook outcomes separately. **Cancel
  run** follows the normal [cancellation](task-cancellation.md) rules.
  Hardware remains reserved until the platform confirms cleanup.
- A compatibility review covers the displayed job version in production.
  Compare **Versions** with the current API before confirming. Resuming a
  version affects all eligible work on it. [Review](job-compatibility-review.md)
  leaves the original code, deadlines, allowance and retry rules in place.
- **Attempt history** shows the latest 12 task attempts. Choose **Earlier
  attempts** to inspect older pages. **Hook history** shows the hook's own
  attempts. A checkpoint resume uses a new attempt and consumes no retry.
- Open **Checkpoint** or **Result** to read JSON after confirmed cleanup.
  Terminal data expires after 7, 14 or 30 days under the accepted plan.
  Repeating the same [submission](task-submission.md) with its retained key
  still returns the original receipt after data expiry.

## Access and retention

Apply `20261224124410_task_api_snapshot` with the matching database package
before deploying the console and workers. New submissions and schedules
save the declared production API and its release on the immutable task pin.
An API awaiting its first release has no version yet. Earlier pins report
that the version was not recorded. A later review or unlink cannot establish
which version was present at acceptance.

The console opens an authenticated EventSource for one run. Each snapshot
replaces the previous one. The server checks the session and current project,
production environment and service access on each refresh, 2.5 seconds
apart plus request time. A disconnect clears the view. Reconnection checks
access again. Denial closes the stream. Closing the page interrupts the
stream, although a database query already in flight may finish.

The run log includes at most 32 recent platform events from the current
attempt window. Each attempt's log expires 7, 14 or 30 days after its
confirmed stop. Other run events age individually. A [storage warning or
output summary](task-data-retention.md) can appear alongside the outcome.
The console never forwards guest output, exception messages,
credentials, task input, checkpoint progress or results in this stream.
Checkpoint and result disclosures use separate owner checks on demand.

## Disposable verification

Follow the [loopback setup](task-execution.md#disposable-verification) with
the development migrations, Redis 7 on PATH, PostgreSQL on loopback and
local Chromium or Chrome. From `apps/web` run

```sh
node tests/run-auth-workflows.mjs tests/linked-api.test.ts
node tests/run-auth-workflows.mjs tests/job-compatibility.test.ts
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
npx playwright test test/console/task-inspection.spec.ts --workers=1 --output=.next/inspection-results
```

The console fixture cuts the actual HTTP response socket. Chromium must
receive a new stream for the selected run. A disposable database trigger
advances the retention window without changing production time or API
inputs. Public workload admission and real provider checks remain separate.
