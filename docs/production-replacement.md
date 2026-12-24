# Production replacement

## Approved acceptance boundaries

- Chromium drives the authenticated Release dialog and branch pushes. Reopen
  it and compare the saved status and identities with the HTTP response from
  the selected fixture guest. This cannot establish real guest or ingress health.
- The owner API and disposable database exercise review, replay, cancellation,
  competing claims, capacity and scoped compatibility holds. They cannot verify
  a provider or the behavior of a real job runner.
- The signed SDK and native node contracts exercise identity, lease limits,
  late results and cleanup. The loopback broker and routing adapter cannot
  establish physical isolation, lease enforcement or production traffic.

## Owner workflow

Use **Build and run** for the first production version. With a serving
frontend or backend, **Build and replace** keeps the current version available
while the candidate starts. **Build only** skips the candidate. The two actions
have distinct review fingerprints. The owner CLI applies the replacement
proposal. A push to the deployed branch also requests replacement. Publishing a
job image never starts an app.

**Serving** identifies the currently authorized commit. **Provenance** shows
the attempted release and published digest alongside the serving identity
when they differ. **Checking readiness** allows cancellation. **Verifying
release** means traffic can reach the new version. **Roll back** returns to
the previous version during that check if it is still healthy. If the
previous version loses readiness, the action disappears. A delayed request
is rejected without stopping the new version or changing job reviews.
A failed verification also requests rollback. After a second ready report, the old
guest is removed. There is no automatic restart of a stopped version.

**Recovery required** keeps the allocation. Check the affected execution or
request its exact stop. A lost stop reply still needs proof. A stale cancel
cannot stop a promoted version. When a guest is unavailable, follow
[execution recovery](execution-recovery.md). A stopped, expired, revoked or
unconfirmed guest is never displayed as serving.

## Admission and routing

Apply the `20261223141711_production_replacement` migration with the database,
console, SDK and Linux manager changes. Drain old app grants before upgrading.
Prior grants lack a serving decision. A ready report alone cannot promote
one of them. Keep existing publication, host and ingress approvals separate.

- The build pins the intended previous release. A verified publication
  and cleanup can reserve the other slot only against that version. The
  account and node locks cover both allocations. They count separately
  against active CU, remaining allowance and physical capacity, including
  guest overhead and image storage. They occupy one steady service at
  the larger size. Only one overlap per owner is admitted. Unissued waits
  retain the normal capacity deadline.
- Management persists a 120-second readiness deadline before issuing a
  service start. The signed slot has a 180-second initial lease, also
  limited by the UTC grant boundary. The local broker and systemd cutoff
  apply during loss of contact. The replacement can renew normally only
  after the previous generation has confirmed cleanup. The native manager
  checks both journals under one service lock. Expiry alone frees no
  capacity. The coordinator rescans the ledger after restart.
- The routing decision is the unique active `serving` or `verifying`
  execution in PostgreSQL. Selecting it and changing compatibility holds
  commit together. A late ready response must still match the current
  grant, source, build inputs, published image, ownership, authorization
  and predecessor. A newer push fences an unpromoted candidate and queues
  behind cleanup. A superseded build can finish.
- The private attachment adapter uses `productionTarget` with the trusted
  owner, project, environment and service. Check the returned execution,
  generation, release, digest and port against the attached guest on each
  request and during forwarding. Fail closed on missing or ambiguous
  authority. The console and node never accept a customer-supplied route.
  The loopback fixture uses this lookup and reads the selected guest's
  published bytes. No public or private guest network was attached here.
- A backend switch refreshes holds for explicitly linked job releases in
  this project and production environment. Published job records supply
  `apiDependencies` or the existing `compatibilityHold.dependencies` map,
  keyed by API service ID. Rollback updates the version and creates a fresh
  hold ID, even when returning to the original version. No release action
  resumes a job. See [Linked production APIs](linked-api-holds.md) for
  declaration, affected attempts and durable review requests.

## Verification

Run `npm run test:node` and the PostgreSQL capacity suite against disposable
loopback infrastructure. After building the database and SDK, run
`npx playwright test test/console/production-replacement.spec.ts test/console/automatic-releases.spec.ts test/console/apply-releases.spec.ts test/console/source-releases.spec.ts --workers=1`
from `apps/web`. These tests use synthetic evidence only. Repeat native tests
and the guest, network, lease, reboot and cleanup checks on separately approved
infrastructure before activation. Public execution stays disabled. Real
ingress, GitHub and GHCR acceptance remain outstanding.
