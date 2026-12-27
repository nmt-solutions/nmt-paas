# Apply a production release

## Approved acceptance boundaries

- Chromium drives the authenticated Release dialog, including ordinary apply,
  changed selections, explicit force and denied attempts. Reopen the dialog
  and check the persisted result, held versions, published digest and response
  from the independent loopback service. This cannot verify a live guest,
  hosted identity, repository provider or registry.
- The owner CLI and authenticated project API exercise the same operation.
  Check exact retries, stale reviews, changed intent, access loss and invalid
  inputs. These checks cannot establish browser usability.
- The persistent reservation and isolated broker and node fixtures expose
  duplicate work, exhausted allowance, unavailable capacity and failed
  publication. They cannot prove real isolation or authorize activation.

## Owner workflow

Open **Release** on a production service. Check the repository, branch and
commit. A first build with no warnings takes one action. A change from the
last published commit, settings or build inputs requires checking **I reviewed
this change** in the same dialog. A subsequent job or API publication, or
an existing affected compatibility hold, requires **Force apply** instead.
The warnings are conservative because the platform cannot infer compatibility
from a commit. The selected action submits the release directly.

- **Build and run** uses the [signed release path](source-releases.md).
- **Build only** keeps the serving version in place. **Build and replace**,
  CLI apply and [automatic releases](automatic-releases.md) use the
  [production replacement](production-replacement.md) checks.
- **Publish job image** [discovers task definitions](jobs-task-setup.md) in
  the isolated build. Review the [current job version and history](job-releases.md)
  after verified publication and cleanup. This action never starts a task,
  changes the version of an existing run or resumes a held job.

The latest request ID and decision appear under **Provenance**. A request can
wait for capacity, be rejected, fail a source or publication check or require
recovery. Only verified readiness establishes a running app.

## CLI contract

Build the Jobs workspace package first. See [release and task clients](console-clients.md)
for setup and where to find the IDs in the console.

From the repository root, use Node 24 or later with a trusted launcher that
supplies one JSON object on standard input. Its `origin` is the exact HTTPS
console origin without a trailing slash. Its `session` is the sealed
`__Host-nmt-session` value for that origin. HTTP is allowed only on localhost
for disposable tests. The launcher owns session acquisition. Do not copy
cookies into shell history, logs or arguments. The command cannot refresh a
session or accept a node or service credential in place of owner sign-in.

```text
node apps/web/scripts/apply.ts <project-id> <service-uuid> <request-uuid> <full-commit>
```

Choose a new request UUID once per release. The command checks the full saved
commit. With no warnings it submits immediately. Exit 2 prints JSON with the
warnings and `retryWith`. Review it and repeat the same command with the
returned `--acknowledge <review>` or `--force <review>` pair. A bare flag
cannot approve anything. Keep the same arguments for a lost reply.

Exit 0 reports the recorded build reservation, including its current state.
For example, `waiting` has no assignment and `released` means the reservation
ended, including cancellation. Repeat the exact command to check the recorded
request. The reply includes the console's `status` when the request is still
the latest release and the reservation hasn't changed during the check.
Exit 1 indicates invalid input, refusal, expiry or an
unconfirmed request. Never infer a successful publication from an exit code.

## Authority and persistence

Both clients use authenticated `project.releaseStatus` and a single
`project.requestRelease` mutation. The server computes the review fingerprint
under the project lock and checks it again at admission. It covers owner,
project, production environment, service and kind, request ID, source and
hardware selection, installation, exact build input versions, prior publication,
running slot, intent, warning text, decision and relevant holds. The review
identifier grants no authority. Current ownership, approved profiles, capacity,
compute, isolation, [broker checks](image-publication.md) and activation apply
to every new request. Exact committed retries return the existing operation.

The existing build reservation's release JSON stores the decision, review and
warnings. Its request UUID stays the release ID through publication and the
separate service reservation. Jobs also require the
[immutable release migration](job-releases.md#publishing-a-version).
The compatibility workflow owns `compatibilityHold` on older job build
records, with a hold ID and dependency versions keyed by API service ID.
Apply reads that state. Production switches refresh affected holds. Job
dependency authoring, notifications and explicit resumption remain Stories 46–48.

Run the isolated checks from `apps/web` after building the SDK and database
packages with `npx playwright test test/console/source-releases.spec.ts
test/console/apply-releases.spec.ts --workers=1`. The browser uses a disposable
database, local registry, broker and node evidence. Real guest, identity,
source, GHCR, network and public workload gates remain closed.
