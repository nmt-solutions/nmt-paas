# Linked production APIs

## Approved acceptance boundaries for Story 47

- Chromium drives the owner's Release dialog to declare a dependency and
  observe linked and independent work across production changes, rollback
  and restart. The loopback route and synthetic guest show traffic and
  assignment outcomes. They cannot establish real host isolation.
- The authenticated settings API checks owner, project, environment, service
  and stale changes. It does not test presentation.
- PostgreSQL publication and routing transactions, a disposable review email
  sink and the task worker check durable decisions, version binding, races,
  retries and resource settlement. They cannot verify mailbox delivery,
  live routing or public activation.

## Owner workflow

In **Projects**, open **Release** for a Jobs service with a saved source.
Select **Depends on** for the project's production backend. The setting
applies to existing and future job versions. The backend can be awaiting
its first release. **Allow calls from** controls task submissions separately.
Neither private networking nor access to a task implies an API dependency.

After a change, **Recent runs** identifies the API and commit that paused
future attempts. **Release history** shows the affected version and the
API release ID. A running attempt can finish and its calls may already
reach the new API. A retry, checkpoint resume or customer hook has to
wait for compatibility review. The owner can still cancel a run.

Unlinking stops future changes from placing new holds. Existing holds
survive unlinking, force apply, allowance restoration and worker restart.
The original deadline and data retention clock keep running. Owners can
[review a hold or flag an external API change](job-compatibility-review.md).

## Transaction boundaries

The project lock orders declaration, [job publication](job-release-holds.md),
[production replacement](production-replacement.md) and task assignment.
The console checks the owner, active project, production environment,
job, backend, settings revision and backend release before saving. A new
backend in a retired service's slot needs its own declaration.

The declaration and each successful publication record the API version
on the job's build, separately from the immutable implementation and pins.
A null version means the API has yet to enter production. A failed build,
readiness timeout or cancelled candidate leaves the last decision intact.
The first observation that authorizes traffic commits a fresh hold ID,
current dependency versions and the cause together with the route. A
rollback records another decision against the restored version, even if
it served previously. Restarting the same version leaves reviews alone.
The [job release reason](job-release-holds.md) and the API reason can coexist.

Each transition affecting jobs also commits one owner review request in
`ApiReviewEmailOutbox`. The candidate's runtime request and transition
distinguish a cutover from its rollback. The foreign key identifies the
owner and exact production operation. The request lists the selected API
release and affected job releases. No payload, result, secret or email
address is copied. The [notification worker](owner-notifications.md)
checks ownership and resolves the verified mailbox separately from routing.

## Disposable verification

Apply the development migrations through `20261224104413_linked_api_holds`
with the matching database package. Follow the [task execution setup](task-execution.md#disposable-verification).
Run these checks from `apps/web` with an isolated loopback PostgreSQL
connection and a local Redis executable on PATH.

```sh
node tests/run-auth-workflows.mjs tests/linked-api.test.ts
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
npx playwright test test/console/linked-api.spec.ts test/console/production-replacement.spec.ts --workers=1 --output=.next/linked-api
```
