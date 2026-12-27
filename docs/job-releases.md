# Immutable job releases

## Story 37 acceptance boundaries

- Chromium drives the authenticated Release dialog through Apply and signed
  deployed-branch updates. Reopen it to check the current version, source,
  task implementations, image digests and failed or superseded attempts. This
  cannot verify a hosted source, registry or workload host.
- The project API and private publication fixture exercise stale reviews,
  ownership changes and overlapping builds. The disposable broker and signed
  cleanup observations cannot establish production isolation or approval.
- The transactional Jobs storage interface checks release selection for new
  submissions and future schedule occurrences, durable pins across publication,
  replay and rollback, and consumer, hardware, allowance and hold boundaries.
  Direct writes to the disposable database test its rejection of in-place
  edits to published code and existing run pins.
  These checks do not accept, schedule or execute a task run.

## Publishing a version

Open **Release** on a Jobs service. Choose **Publish job image** to build the
selected commit. Review the warnings and use **Force apply** when required.
A signed push to the deployed branch uses the same publication checks.
**Current version** identifies the last successful release even while another
commit is building. **Release history** shows the last 20 finished requests.
Expand a row to see the release ID, repository, branch, commit, selected source
and hardware fingerprint, archive and image digests, and published task exports.

Apply the `20261224033354_job_releases` migration before starting management.
Each version belongs to one production job service. The release ID is the
original build request ID. Verified publication, the matching signed cleanup
and insertion of the version share the final database transaction. The broker
can store its receipt earlier. A cancelled, superseded, failed or unconfirmed
build never advances the version. The original build keeps its receipt, input
versions and mutable compatibility state. The separate version records the
executable identity and discovery result. Rebuilding identical code can
produce the same digest under a distinct release ID.

Changes to consumer access and task sizes remain separate. When another
commit on the same branch fails, the previous bindings remain visible. Owners
can revoke a caller immediately. Granting access or changing hardware requires
a successful build of the current selection. Changing the
installation, repository, branch selection or root does not transfer access.

## Private transaction contract

The trusted caller supplies its authenticated scope and a run ID to
`pinTaskRelease` inside its own database transaction. A submission must name
an authorized active consumer or use the authenticated owner's console origin.
Only the scheduler may supply a schedule
origin, once per occurrence with a fresh run ID. Select a version at that
point, never when saving a schedule. Look up the task in that version alone.
If it was removed, fail the request. A pin holds the release and task ID,
original caller or schedule identity, and selected task hardware. A failed
transaction rolls back the pin.

`readTaskRelease` resolves the original implementation under the current
owner, project, production environment and service. Its hold status reflects
the build's current compatibility state. A pin grants no execution authority.
[Task submission](task-submission.md) owns caller authentication, idempotency,
payloads and acceptance. Scheduling, delivery, execution and subsequent hold
checks are separate workflows.
Keep all referenced artifacts and build records for the lifetime of their
pins. A foreign key prevents removal of a referenced version.

## Disposable verification

Use the [isolated console setup](console-status-and-logs.md). From the repository
root with offline dependencies and Chromium available, run

```sh
npm ci --offline --no-audit --no-fund
npm test --workspace @nmt/jobs
npm run build --workspace @repo/api-sdk
npm run build --workspace @repo/database
npm run test:image-publication --workspace web
npm run build --workspace @repo/redis
npm run build --workspace @repo/queues
npm run lint
npm run check-types
cd apps/web
npx playwright test test/console/job-releases.spec.ts test/console/jobs.spec.ts test/console/apply-releases.spec.ts test/console/automatic-releases.spec.ts test/console/source-releases.spec.ts --workers=1 --output=.next/console-results
```

The private fixture runs the transaction contract against the same disposable
database used by Chromium. It supplies synthetic run identities and deliberately
rolls back one transaction. It cannot establish durable trigger acceptance or
live provider readiness. Public workload admission and real host, GitHub and
registry checks remain closed.
