# First customer rehearsal

This is the local part of [Story 75](https://github.com/nmt-solutions/nmt-paas/issues/122).
Hosted sign-in and public workloads stay closed.

## Approved test boundaries

Follow the [Testing Decisions in #28](https://github.com/nmt-solutions/nmt-paas/issues/28).

- Drive the console in Chromium from a fresh synthetic identity. Check the
  production services, published Job version, task results and account after
  reload and a change of owner. The UI cannot prove transaction ordering.
- Use protected HTTP routes for denied reads and writes, including the
  unmodified admission settings with synthetic credentials. This cannot
  establish hosted identity or external provider permissions.
- Check observable effects through disposable SQL connections, loopback app
  responses, the Jobs SDK and simulated capacity and billing peers. These
  fixtures cannot prove isolation, physical resources or real payment.

## Repeat locally

Use a clean checkout with a populated npm cache, local Chrome or Playwright
Chromium, Redis, OpenSSL and PostgreSQL 18.6. Follow the
[release runner setup](release-verification.md#run-the-local-journeys).
This selection needs the server tools only. On Windows, in a fresh temporary
directory run `npm pack --offline --ignore-scripts @embedded-postgres/windows-x64@18.6.0-beta.19`
and extract with `tar.exe -xf embedded-postgres-windows-x64-18.6.0-beta.19.tgz`.
Put its `package/native/bin`, the Redis directory and OpenSSL on this
terminal's PATH. Keep System32 before Git's usr/bin. Use an empty temporary
directory for the process-local Node compile cache. No provider keys,
external addresses or existing databases are needed.

Run these commands from the repository root, one at a time. Keep the
configured release reporter for execution. The listing only checks discovery.
The runner uses one worker, no retries and a separate output directory per
project. Save failed and successful runs separately.

```powershell
npm ci --offline --ignore-scripts --no-audit --no-fund
npm run build --workspace @nmt/jobs --workspace @repo/api-sdk --workspace @repo/database --workspace @repo/redis --workspace @repo/queues --workspace api --workspace worker
npm run test:release --workspace web -- --list --reporter=list
npm run test:release --workspace web -- --project=account
npm run test:release --workspace web -- --project=existing-capacity
npm run test:release --workspace web -- --project=versions
npm run test:release --workspace web -- --project=owners
npm run test:release --workspace web -- --project=onboarding
node --test apps/web/tests/release-runner.test.mjs
npm run test:node --workspace @repo/api-sdk
npm test --workspace @nmt/jobs
npm run lint
npm run check-types
```

The [console fixture](../apps/web/test/console/fixture.ts) makes a temporary
application copy without developer environment files. Each journey uses
synthetic identity and service credentials. The combined test uses private
PGlite databases for management and custody, disposable PostgreSQL for the
order, Redis for task delivery and simulated node, source and billing peers.
Keep capture of browser video, screenshots and traces off for this test.
The worker tears down its listeners, processes and temporary files.

## Scope of the rehearsal

The [combined journey](../apps/web/test/postgres/first-customer.spec.ts)
starts with an empty dashboard. Use **Account** to check the shared Free
allowance, then **New project** to select the four services. Save the
hardware for each service. Request the database before introducing any
node. The request should keep its deadline through reload. A reservation
after simulated capacity arrives should still require **Provision PostgreSQL**.

Connect GitHub from the service's **Source** dialog. The browser intercepts
the installation redirect and returns the console's state. The source peer
supplies a single synthetic repository. Publish the two app roots and the
Job release. A separate browser context opens the frontend without console
cookies. The page runs ordinary JavaScript and reads the backend over
loopback HTTP. A fixed backend adapter reads disposable PostgreSQL through
the private gateway on each request. After a second connection updates the
order, a reload shows the changed quantity on the same execution. The test
submits that order through the Jobs form.
The task runs through the Jobs SDK in a permission-limited Node child.
This checks real SQL, app selection and task input and output. It does not
exercise a customer backend process, a guest private network
binding, an automatic backend trigger, a real image build or a Linux guest.

The billing example uses a synthetic INR rate card, an intercepted checkout
script and a signed loopback capture event. The price applies only to this
fixture. The combined journey does not allocate a machine or authorize
spending. The separate capacity batch exercises the existing-host protocol
against disposable HTTP peers.

## Local evidence on 25 December 2026

The worktree and integration branch started at
`34a5daff6eb80865b6711e7f07ac642ff2614f55`. The tested code is in
`4193e9cf251a9c601b7827ed8c61a880196c186e`. The run used Windows x64,
Node 26.12.0, npm 11.20.0, Playwright 1.66.1, Chrome 159.0.8154.113,
PostgreSQL 18.6, Redis 8.10.3 and OpenSSL 3.5.7. The release listing contains
91 cases in 33 files. Keep these results separate from prior runs.

### What passed

The five browser batches passed **34 distinct cases** between 17:38 and
17:47 UTC. There were no skips or automatic retries. Four batches add
14 cases to the release selection. The 20 owner cases are also in the
Story 73 selection. The other 57 listed cases were outside this run.

| Batch             | Cases | Observed result                                                                                                                                                                                                                                                                                                                      |
| ----------------- | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| account           |    10 | A synthetic sign-in granted 200 CU-hours. An explicit Free reservation request received 403 with admission closed. Checkout stayed unavailable without approved rates.                                                                                                                                                               |
| existing-capacity |     2 | A lost bootstrap reply reconciled to one node and one reservation. Failed preflight added no capacity. Confirming cleanup removed the temporary identity and kept the slot held.                                                                                                                                                     |
| versions          |     1 | Projects showed versions 1, 2 and 3 after reload. Failed publication kept version 1. An unauthorized replacement kept version 3.                                                                                                                                                                                                     |
| owners            |    20 | With the checked-in activation settings and synthetic credentials, login, callback, Account, project creation and Admin stayed closed. Protected reads and writes returned 503. Writes to start, release, Jobs and checkout also returned the uncached sign-in error. Credential rotation, expiry and revocation denied old clients. |
| onboarding        |     1 | One owner created two projects, released both apps and a Job, used private SQL, reconciled a compute extension and recovered the original row after signing back in.                                                                                                                                                                 |

In **onboarding**, Orchard had a single production environment. The owner
selected 0.5 CU and 256 MB RAM for each app and the Job service, and
0.25 CU and 1 GB RAM for PostgreSQL. The project showed ports 3000 and 8080. The page displayed order 75 with six crates. After queue delivery
the version 1 task result still showed 12 labels on reload. Stopping the
backend returned HTTP 503 and the live frontend showed **Orders offline**.
The SQL row remained readable. External SQL was denied. Stopping the
database denied even the private consumer.

After both apps and the database stopped, Account showed zero active CU
and seven usage entries including three builds. Replaying the synthetic
₹150 capture left one 100 CU-hour extension. Creating Nursery with another
frontend preserved Orchard's exact usage, the 200 included hours and the
extension. A second user saw no projects, service statuses or purchases.
The same Job history request changed from 200 to 404. The original owner
signed back in, saw the manual stop, restarted PostgreSQL and read order
75 with six crates again. The final stop left no fixture guests.

The 38 supporting checks passed separately. One tested omission and
repetition in the reporter, nine covered the signed node and publication
contracts and 28 exercised Jobs discovery, execution, local development
and clients. Scoped Prettier passed. Both root checks ran the web workspace
and reused seven cached results each.

### Failures during development

- Publishing version 1 succeeded in the release dialog, but the project
  row showed **Not running** after reload. The row now reports the latest
  published version in the owner's production environment. A pending build
  or a failed publication cannot replace that version.
- The database row also showed **Not running** while Hardware showed a wait
  with a deadline. It now uses the same reservation description as Hardware.
  Aborting a subsequent status read while PostgreSQL was running reproduced
  the same incorrect label. The row now shows **Status unavailable** until
  a successful read. Each regression failed before its change and passed
  afterwards.
- The sample HTML omitted its character encoding and the browser misread
  the separator in the order summary. Declaring UTF-8 fixed the example.
  The original service fixture had no quote picker. Only the new journey
  adds the existing loopback billing peer to the combined service fixture.
  The first combined billing run compared rendered usage with raw text
  after adding another project. The number agreed, but the line breaks
  differed. Both reads now use rendered text.

## Release remains blocked

The default console has no activation step in this procedure. Do not infer
permission to enable hosted sign-in, a profile or a public workload from
credentials, fixture results or a merge. There is no partial launch.

- [#27](https://github.com/nmt-solutions/nmt-paas/issues/27) still requires
  the separate approved Linux/KVM target. Confirm the installed stack and
  every offered profile with actual resource pressure, overhead, isolation,
  build and cancellation, storage ownership, usable capacity and protected
  WAL evidence (P02, P03, P05, P07, P09). Verify termination and cleanup.
  The Go and cross-producer checks in the [release inventory](release-verification.md#outstanding-release-evidence)
  remain outstanding. Preserve Windows Application Control.
- Keep GHCR (P14) and DNS/HTTPS deferred. P15 needs hosted WorkOS, GitHub
  App and domain ingress evidence. Verify final registry transport,
  notification and private bucket permissions. P16 needs real merchant
  eligibility, collection and renewal checks. P18 needs authorized machine
  provisioning, reconciliation, retirement and independent sanitization.
  The failed erase target stays quarantined.
- [#121](https://github.com/nmt-solutions/nmt-paas/issues/121) requires
  independent assessment and disposition, witnessed operational and key
  recovery, abuse response, provider permissions and explicitly authorized
  live payment checks. Follow the [operational procedures](operational-readiness.md).
  The earlier [intermittent checkpoint and restore failures](release-verification.md#initial-failures-and-corrections)
  remain unexplained.
- [#122](https://github.com/nmt-solutions/nmt-paas/issues/122) requires
  accepted evidence for all preceding work and the complete first customer's
  UI journey on approved infrastructure before public self-service opens.
