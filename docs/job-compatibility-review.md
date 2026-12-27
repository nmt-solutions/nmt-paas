# Review a held job release

## Approved acceptance boundaries for Story 48

- Chromium drives the owner's Release dialog to flag an external API change,
  inspect dependencies and resume one version. Reloads and synthetic guest
  outcomes check persistence, deadlines, allowance, retries and cleanup.
  This cannot verify actual Linux isolation or provider behavior.
- The authenticated console API checks owner, project, environment, service,
  release and stale decisions. It cannot establish browser usability.
- PostgreSQL transactions, the review outbox and the disposable worker check
  ordering across publication, declaration, routing, rollback and assignment.
  They cannot establish live email delivery, traffic or public activation.

## Resume one version

Open **Projects**, choose **Release** for the Jobs service and expand
**Release history**. Open the version marked **On hold**. Check its commit,
the change that prompted review and the current production API. Choose
**Older releases** to reach versions beyond the latest 20 builds. After
checking compatibility, select **I reviewed version … for production** and
choose **Resume version …**.

Only that version becomes eligible. The worker still checks the original
code and hardware, access, allowance, capacity, retry policy and deadline.
Review cannot repeat an interrupted unsafe attempt, extend a deadline,
restore expired data or restart cancelled work. Pending customer hooks
keep their separate limits and outcomes. Running attempts and mandatory
cleanup continue independently.

## Flag a change outside NMT

Open the affected version in **Release history** and choose **Flag external
API change**. Repeat for each affected version. This pauses future attempts,
including queued retries, checkpoint resumes and customer hooks. Flagging
another change requires fresh review, even if the version is already on hold.
NMT retains any [job publication](job-release-holds.md) and
[linked API](linked-api-holds.md) reasons. It does not inspect external APIs.

## What the decision covers

Only the owner's authenticated mutation can acknowledge a hold. Review email
identifies affected releases. Opening a link has no effect. Force apply, an
automatic release, unlinking and renewed compute allowance cannot acknowledge
a hold either.

History and the mutation both read the active project and job under the
same project lock used by publication, traffic changes and task assignment.
The server recomputes the review fingerprint from the owner, project,
production environment, job, published release, API declaration, live API
version, saved dependency snapshot, current hold and last reviewed hold ID.
A rollback can restore the same API release with a new hold ID. An unlinked
API can remain in the reasons without appearing as a current dependency.
If anything changed, review the latest details again.

The build's release record stores the last approved hold ID, dependency
versions and review time. The same transaction removes that hold. No run,
attempt, checkpoint, usage entry or delivery time is rewritten. The normal
worker checks eligibility on its next delivery.

## Disposable verification

Use the [task execution setup](task-execution.md#disposable-verification)
with migrations through `20261224104413_linked_api_holds`. No additional
migration is needed. From `apps/web` with a disposable loopback PostgreSQL
connection and Redis 7 on PATH, run these checks.

```sh
node tests/run-auth-workflows.mjs tests/job-compatibility.test.ts
node tests/run-auth-workflows.mjs tests/linked-api.test.ts
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
npx playwright test test/console/job-compatibility.spec.ts test/console/linked-api.spec.ts test/console/job-releases.spec.ts test/console/task-execution.spec.ts test/console/task-checkpoints.spec.ts test/console/task-hooks.spec.ts test/console/task-retries.spec.ts test/console/task-cancellation.spec.ts --workers=1 --output=.next/compatibility-review
```
