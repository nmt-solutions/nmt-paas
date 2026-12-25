# Task data retention

## Approved acceptance boundaries for Story 64

- Chromium follows a signed-in owner through a wait, review, restart, storage pressure and expiry. Check the visible log, saved progress, final result and original receipt on replay. Synthetic guests cannot establish Linux isolation.
- The Jobs SDK and signed task channel exercise encoded byte limits, untrusted output and stale replies. They cannot prove a hosted execution or a browser disclosure.
- PostgreSQL, the deployment log API, Redis and the private object adapter exercise concurrent reservations, collection, failed removals and access before collection. Disposable fixtures cannot verify a deployed provider.

## What an owner can recover

In **Projects**, select the job service, open **Release** and choose **View run**.
Attempts and hooks keep their own logs for 7, 14 or 30 days from confirmed
stop on Free, Starter or Pro respectively. An earlier attempt can show
expired logs while the same run still has a readable checkpoint. Running
services keep their platform events until the execution ends.

Payloads, checkpoints and results use the plan at acceptance. Their 7, 14 or
30 days start at terminal completion. A compatibility hold, queue delay,
retry, durable wait or unconfirmed stop consumes the absolute run lifetime
without starting this clock. A read checks the deadline even when cleanup
is behind. A private result gets a second check after object storage replies.

Reusing an accepted key returns the original run and its expiry status.
The receipt, fingerprint and pinned release survive collection. The key
remains protected while active and through the later of 30 days after
acceptance and 30 days after completion. Cleanup also keeps the private
object receipt. An expired run cannot accept a late result or checkpoint.

## What counts toward storage

The [catalog](config/platform-defaults.v1.json) sets a shared limit of
2, 20 or 100 billion bytes across an owner's projects. The owner lock
serializes admissions for retained images, private uploads and reservations,
scheduled inputs, accepted payloads, results, checkpoint versions and
stored output. A private result is counted once by its manifest. Expired
objects awaiting removal still count until storage confirms removal.

Submission also checks the inline payload, queued count and bytes, direct
children, descendants and depth. Waits recheck queue capacity and the
remaining wait count. The broker checks the encoded size of each result
and checkpoint against the pinned and current limits. A full account can
still inspect or cancel accepted work. If a new result or checkpoint cannot
fit, the attempt reports a storage interruption and follows normal cleanup
and [retry rules](task-retries.md).

Guest stdout and stderr share the execution's byte ceiling and rolling
second. The SDK reports a count and truncation flag only. The broker
generates the visible text and stores it only if space remains after
saving the result or checkpoint. The guest can misreport its own count,
but cannot submit log text. A missing summary is valid for older guests.
Platform status and storage warnings do not contain customer output.

The existing app deployment history limits stored UTF-8 output across
writers to 10, 50 or 250 million bytes per execution and 100,000, 250,000
or 1,000,000 bytes per rolling second. Truncation preserves character
boundaries. A full or expired deployment history leaves the independent
live runtime stream available while access remains valid.

## Disposable verification

Apply the development migrations through `20261224235244_retained_logs`
with the matching database package. For imported deployments without
recorded plan terms, the migration uses the stored account plan and the
last update of completed builds. New deployments pin retention on first
output and set the deadline once at completion.

Use the [loopback setup](task-execution.md#disposable-verification).
Run the SDK and worker fixtures from the root and each database suite in
its own disposable schema. The Chromium fixtures advance only local
timestamps and use synthetic storage receipts.

```sh
npm test -w @nmt/jobs
npm run build -w @repo/database -w @repo/api-sdk -w @repo/redis -w @repo/queues
npm run test:runtime-logs --workspaces --if-present
cd apps/web
node tests/run-auth-workflows.mjs tests/retained-logs.test.ts
node tests/run-auth-workflows.mjs tests/artifacts.test.ts
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
node tests/run-auth-workflows.mjs tests/task-schedules.test.ts
node tests/run-auth-workflows.mjs tests/image-cleanup.test.ts
npx playwright test test/console/task-inspection.spec.ts test/console/task-checkpoints.spec.ts test/console/task-execution.spec.ts test/console/status-logs.spec.ts --workers=1
npx playwright test test/console/source-releases.spec.ts -g "an owner builds" --workers=1
```
