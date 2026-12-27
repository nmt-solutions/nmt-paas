# Local review checks for #28

The review covers the integration base `d192fc9`. These checks use the
approved testing boundaries in #28.

- The console in Chromium checks owner actions, denial, status after reload,
  dependency ordering and the first customer rehearsal. The peers are local.
- The application API and signed SDK contracts exercise authorization, guest
  identity, delivery and cleanup. They cannot establish physical isolation.
- Disposable PostgreSQL exercises transaction races, ledger settlement,
  deadlines and the UTC reset. The fixture controls time and node replies.
- Private transport and adapter tests use synthetic, isolated peers. They
  cannot verify real providers, host enforcement or independent assessment.

Hosted identity and public execution were closed on that review base.
For the current release see [sign-in](console-sessions.md) and
[production verification](production-release.md).

## Specification findings

### 1. Private build broker — partially implemented

`startReleaseBroker` in `apps/web/src/services/publication/private-broker.ts`
starts a dedicated loopback listener with the API's signed context router.
The publisher owns the staging scope. Only the authenticated attachment
matching the assigned node may solve a build. The private listener test in
`apps/web/tests/image-cleanup.test.ts` used a synthetic archive. An altered
request and a replay each returned 401. The selected file reached the correct
solver once. A simulated failure produced no publication and the stage was
removed. The API disconnect tests covered cancellation.

On Linux amd64 the node manager's `release-broker` mode accepts one bounded
request per Unix connection. `release_server_linux.go` checks the peer
executable, current local journal and approval, and persists a handoff before
calling a separately pinned provisioner. It accepts only an exact verified
response. Cleanup remains available after admission is withdrawn. A missing
provisioner cannot supply a receipt. Both Go vet targets and Linux test
compilation passed. The Unix socket test was not executed on Windows.

The physical provisioning and tunnel implementation is still missing.
An operator needs a reviewed binary matching `provisionerDigest` at the
other end of `/run/nmt/provisioner.sock` and a private transport that binds
each management handle to the enrolled machine. It must signal preparation
once mounts are ready, wait for the bounded solver to finish before sealing
the export, and prove observations and detach independently. Neither the
console nor this listener manufactures those observations. No actual
BuildKit, image distribution, scanner, VM or cleanup result is claimed.

### 2. Infrastructure connections — partially implemented

`management-network.ts` binds both address families for a single private
route, uses current production lookup for hosted HTTPS and exposes a private
PostgreSQL endpoint per volume. `attachment-listeners.ts` binds only
loopback, requires mutual TLS for private streams and closes open sockets on
withdrawal. `postgres-endpoint.ts` pins the tunnel leaf, rejects concurrent or
older attachments and scopes the writer monitor, backup work and users of
the current socket to the writer lifetime. The database gateway still
requires its own TLS and database authentication.

The authentication suite exercised wrong peer certificates, revocation,
loss of dual-stack readiness and ownership changes. The frontend-only
Chromium journey served the correct guest over local HTTPS and rejected a
different generation. The mixed customer journey used the scoped writer
monitor against disposable PostgreSQL. The outer PostgreSQL tunnel and
live backup chain have no physical validation. A reviewed provisioner must
still supply trusted port handles, certificate issuance, guest isolation,
the actual data mount, backup storage and a separately verified ingress
path. No public listener, DNS change or external database access was added.

### 3. Runtime and Job bindings — partially implemented

`scoped-secrets.ts` and the private broker gate delivery on the exact
pending execution, release, current binding versions, custody and enrolled
peer. The audit and one-use claim commit before disclosure. Unknown
delivery requires a new execution. The browser release test checked the
runtime key separately from the build token. The Job handoff test rejected
the wrong peer, generation and replay, excluded an unbound value, checked
the committed audit and confirmed buffer erasure.

`release_linux.go` requires a separate read-only tmpfs and exposes it only
at `/run/nmt-secrets` for runtime and Job consumers. The reviewed provisioner
must materialize exactly those files, seal them and prove destruction at
detach. Actual guest visibility, isolation and erasure still need #27.

### 4. UTC reset — fixed locally

`bounded-executions.ts` preserves eligible serving intent at the signed
cutoff. The writer regression initially recovered zero writers. After the
fix two recovery workers restored one new generation on the original disk
only after signed detach. The old grant retained 10,250,000 milli-CU-ms
and the new grant started with zero usage. The suspension browser journey
checked manual stops, a waiting dependency and a second funded reset
without an owner action. The new guest retained the selected image.

### 5. Plan changes — fixed locally

The funded Free-to-Starter task initially reported interruption.
`plan-terms.ts` now distinguishes a covering tier from a downgrade. A
real-time renewal kept the original execution, deadline and log limit,
extended the lease and produced one result from one assignment. The
reverse transition fenced a paid task without replay. The resource
suite also checked racing funding holds and paid writer expiry.

### 6. Owner request limit — fixed locally

`management-limit.ts` uses the locked account, effective plan and database
clock for a rolling minute across sessions, tRPC procedures and verified
HTTP clients. Each procedure in a batch counts. A stream counts at open.
Workers, unauthenticated requests, sign-in, logout and provider callbacks
do not consume the owner's window. Apply the management window and guest
audit migrations with these changes.

In the browser 118 authenticated invalid requests and a batch of two
filled the Free window. Both HTTP and tRPC returned 429 with 45 seconds
remaining, then recovered at 60 seconds. Previously the read returned 200.
Exactly ten of sixteen concurrent requests won the last ten slots. The
other account remained usable. A plan change retained the previous usage.

## Standards findings

1. **Effect context** — fixed. The transaction receives caller evidence and
   scoped custody. Withdrawn runtime evidence originally admitted a task.
   The regression now refuses it and permits reuse of the idempotency key.
   The failed outbox case also rolls back the pin and reservation.
2. **Checkpoints** — fixed. `task-checkpoints.ts` limits encoded bytes before
   Schema decoding and checks canonical serialization. Owner inspection
   now refuses a damaged duplicate-key checkpoint. Valid resume still works.
3. **Clock** — fixed. Publication samples the Effect clock before handoff.
   Cleanup uses DateTime. The cutoff test previously observed one image
   read at expiry and now observes none.
4. **Theme** — fixed. `app-details.tsx` uses the shared status and foreground
   colors. App and log journeys passed. No pixel comparison was performed.
5. **Results** — fixed. Both authorized exchanges use the shared canonical
   decoder. A second result after the successful renewal was rejected.
6. **Transaction type** — fixed. The database package exports one inferred
   transaction type. All eight workspaces passed their type scripts.
7. **Claim responsibilities** — narrowed. Writer preparation is separate.
   Claim, funding, generation and lease decisions still share the transaction.
   Concurrent restoration and the lost-stop tests passed.

## Local evidence limits

The first-customer test observed six crates, updated PostgreSQL to nine
and read nine through the same backend execution. The Jobs form returned
18 labels. A restart preserved the changed row. This is controlled SQL and
synthetic application traffic. An automatic customer backend trigger and
real workload hosting remain unverified.

In the implementation worktree both root checks failed starting Turbo
with `spawn UNKNOWN`. The individual workspace scripts passed. On the
integration branch both root commands passed without cached results.

## Integration follow-up on 26 December 2026

The full Account checks exposed an interaction between sign-in and the new
request limit. When the initial compute grant failed, the next authenticated
read could persist an empty Free account. The limiter now commits the first
grant and account together if it wins account creation. The failed-grant
test checked rollback and a successful retry through **Try again**.

An Account run excluding the new limit check still passed with ten cases.
The release configuration now requires ten cases from `console/account`
and one from `console/account-quotes`. Discovery lists 92 tests in 33
files. Filtering out the management window now reports a missing case.

Use the [local runner setup](release-verification.md#run-the-local-journeys).
Run these batches separately with one worker and the required reporter.

```powershell
npm run test:release --workspace web -- --project=account
npm run test:release --workspace web -- --project=usage
npm run test:release --workspace web -- --project=onboarding
npm run test:release --workspace web -- --project=workers
npm run test:release --workspace web -- --project=recovery
npm run test:runtime-logs --workspace web
node --test apps/web/tests/release-runner.test.mjs
npm run lint -- --force --concurrency=2
npm run check-types -- --force --concurrency=2
```

All 19 Chromium cases passed in these batches without retries. The checkpoint
and point-in-time restore checks passed with their original timeouts. The
earlier intermittent failures in those two checks remain unexplained.

The 137 supporting checks
include 60 authorization, 14 image cleanup and broker, 19 secret custody,
15 task submission, nine resource start, seven task execution, nine runtime
log, three private API and one release reporter case. The first six groups
used fresh schemas on disposable loopback PostgreSQL. These counts overlap
earlier runs.

Go vet passed for Windows and Linux amd64. The Linux tests compiled.
Windows Application Control still limits execution. The reviewed Linux
provisioner and private transport are missing. Real attachments, verified
guest secret delivery, backups and the independent #121 and approved-host
#122 checks remain outstanding. P14 stays deferred and P18 stays quarantined.
