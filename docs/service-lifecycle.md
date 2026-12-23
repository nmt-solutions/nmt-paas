# Production service controls

## Approved acceptance boundaries

- Drive the authenticated Release dialog in Chromium, reopen it after lost
  replies, and check the loopback app response, guest identities and saved
  data. This verifies the console workflow with disposable services only.
- Submit concurrent, repeated, changed and foreign requests to the owner API
  and check the durable result and observable effects. The isolated database
  and node cannot validate a guest filesystem or real isolation.
- Exercise the signed execution and broker contracts with stale observations
  and missing cleanup evidence. Real termination, persistent storage and
  routing still require independent acceptance on the approved Linux host.

## Owner workflow

In **Projects**, choose **Release** for a production frontend or backend.
Build and run the first version. **Stop service** removes that guest's
route and returns compute after confirmed cleanup. **Start service** runs
the last serving image again with the same data. **Restart service**
requests both steps in order. Expect downtime during a restart. The
service gets a fresh guest, credential and generation on each start.
To change CPU and memory while keeping the same data, see
[Resize a production app](app-resizing.md).
Job images and database hardware reservations have separate lifecycles.

**Desired** shows the owner's intent. **Observed** reflects the signed
guest state. When these differ, both appear beside the controls.
**Service details** shows matching states and the operation, execution
and volume identities. If the reply is lost, reopen the dialog. **Check
service** requests a fresh observation. **Retry stop** repeats cleanup of
the same guest. A pending restart continues only after proof. If the new
guest's start is unconfirmed, **Stop service** ends that attempt and
leaves the service stopped. If the node is unavailable, follow
[execution recovery](execution-recovery.md).
Missing contact, expiration and revocation leave hardware held.

Branch pushes can publish images while stopped. They cannot wake a
manually stopped service. **Start service** reopens the pinned version.
Choose **Build and run** to request a new version. Replacement, standby
cleanup and rollback keep their [separate controls](production-replacement.md).
Restarting the same version does not acknowledge or clear job holds.
Before starting or restarting a saved version, the console checks that
the repository, GitHub installation and build secrets still match. If
they changed, a delayed request is refused before stopping a running
service. The owner can still stop it or build a new release.

## Persistence and deployment

Deploy the `20261223150656_service_lifecycle` migration, SDK, console and
native manager together after draining earlier grants. Keep earlier
receipts for audit. A receipt without proof of retention cannot authorize
a new writer.

- The authenticated project API accepts an operation UUID, exact request,
  generation, release and service revision. PostgreSQL locks ownership
  and serializes the service. An identical replay returns the saved
  operation. A changed or stale request cannot command a later guest.
- The operation and stop claim or start reservation commit together.
  Confirmation of a restart's stop and the new reservation also commit
  together, including when an inspection recovers the receipt. Pending
  reservations survive a coordinator restart. Once issued, a start is
  never blindly redelivered. New execution still requires the original
  verified publication, installation, inputs, eligible hardware, node,
  allowance, capacity and readiness.
- An explicit service stop allows up to 30 seconds for graceful exit
  within the lease, then up to 30 seconds for forced cleanup and proof.
  Only the enrolled node's timely, signed receipt for that operation,
  execution, generation, volume and sequence releases the hold. Retained
  storage continues to count separately from compute.
- The trusted broker must keep the service volume separate from the
  guest's disposable disk. It must verify owner, project, environment,
  service, node, volume, quota and exclusive attachment. Return the
  matching `volumeId` with each service reply. For detach and absence,
  attest `retained` only after verifying the volume still exists and the
  execution has no attachment. Never substitute an empty filesystem for
  missing data. The manager checks the mount before use. Production
  requires an independently reviewed broker and verified durable storage.

## Verification

After building the database and SDK packages, run the Playwright
`service-lifecycle`, `production-replacement`, `automatic-releases`,
`apply-releases` and `source-releases` console specs. The disposable
adapter serves image bytes and stores a marker on disk for the scoped
volume. Run `npm run test:node` and `npm run test:capacity --workspace web`
with a disposable loopback PostgreSQL connection for the latter.
Repeat the Go tests and the guest, detach, recovery and storage checks
on the authorized Linux runner before activation. The shipped workload
and release settings stay closed.
