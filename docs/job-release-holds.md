# Compatibility holds after a job release

## Approved acceptance boundaries for Story 46

- Chromium drives the owner's Release dialog through publication and worker
  restart. It checks the compatibility notice, pinned runs, new submissions
  and guest outcomes. Synthetic guests cannot prove host isolation.
- The PostgreSQL publication and email outbox contracts check atomic holds,
  owner scope, failed and repeated publication and durable review requests.
  The disposable sink cannot establish delivery to a real mailbox.
- The worker, queue and signed guest contracts exercise dispatch races,
  retries, checkpoint resumes, hooks, deadlines, cleanup and usage. The
  loopback fixtures cannot verify physical fencing or public activation.

## What the owner sees

Open **Projects** and choose **Release** on the Jobs service. **Recent runs**
shows each run's original version and deadline. A paused run identifies the
publication that requires compatibility review. **Release history** shows
which versions are on hold. An owner can still cancel a paused run.

New submissions with a fresh retry key and future schedule occurrences use
the latest successful version. Reusing an accepted key returns the original
run. A guest that already has its assignment can finish on the original code.
A compatibility hold cannot protect calls that are already in flight.

## Publication and recovery

The same project lock orders publication, acceptance and dispatch. After
the publisher and cleanup receipts pass validation, PostgreSQL commits the
new version and a fresh hold on each older version with outstanding work
in that service and production environment. A failed or superseded build
leaves the previous decision in place. Replaying a committed publication
cannot create another version or renew its hold.

The hold records the new release ID and version on the older build. It
preserves any dependency versions. The immutable implementation and run pin
stay in place. Queued starts, retries, checkpoint resumes and pending hooks
must pass the hold check before assignment. Restoring allowance, restarting
the worker or forcing another publication cannot clear the hold. The original
deadline, customer data retention and [mandatory cleanup](task-cleanup.md)
continue independently.

The same commit queues one owner review request in `JobReviewEmailOutbox`
for the publication, listing the affected release IDs. No input, checkpoint,
result or email address is copied. The [notification worker](owner-notifications.md)
checks the current owner, project, service and mailbox before sending. Email
delivery is separate from [owner review](job-compatibility-review.md).
[Linked production APIs](linked-api-holds.md) have a separate outbox for
routing changes.

## Disposable verification

Apply the development migrations through
`20261224092010_job_review_email_outbox` with the matching database package.
Use the [loopback setup](task-execution.md#disposable-verification). From
`apps/web`, run

```sh
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
npx playwright test test/console/task- test/console/job-releases.spec.ts --workers=1 --output=.next/job-holds
```

The retry, checkpoint and hook tests deliver work while held after a restart.
Only the disposable fixture simulates a later review to check that the
original code can still run. There is no production review bypass.
