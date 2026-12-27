# Bounded executions

## Approved acceptance boundaries

- The primary Chromium journey drives the console from a saved size through reservation, start, reload, inspection and cleanup. A private loopback runtime exposes independent effects and lost replies. This can establish customer-visible results and persistence, but cannot establish VM isolation.
- The authenticated project API and disposable PostgreSQL check current ownership, concurrent handoff, capacity, allowance, retirement, withdrawal and stale results. They cannot establish how status is presented.
- The SDK and signed Go HTTP contract check exact scope, node identity, restricted options, response binding and replay. A fixture cannot establish kernel enforcement.
- The native adapter and separate approved Linux/KVM run check real guest and whole-sandbox limits, independent identities and termination. Only actual measurements on the pinned stack can contribute to profile acceptance. No fixture grants activation.
- After operator revocation, the browser must withdraw the running status and unavailable controls even after reload. The project API must keep the reservation on reads and replay. Neither check proves termination on a revoked node.

## Current scope

**Real acceptance is blocked.** The shipped console has public admission
closed, an empty profile list and no enrolled node. The accepted P01 boot
does not prove P02 or P03. The installed Kata 4.3.1 stack dropped guest
PID limits. In a bounded test on the same host, the stock guest reached 141
tasks. The [candidate pair](production-release.md#kata-process-limits)
stopped at 128 and rejected the next 13 attempts. Two simultaneous diagnostic
guests with separate boot identities also returned valid signed proofs.

Each plan's process and open file limits were tested on the shared
`free-256` size. Free stopped at 128 tasks and 1,024 descriptors, Starter
at 256 and 4,096, and Pro at 512 and 8,192. Each guest rejected 13 additional
processes and returned `EMFILE` on the next open. In each five-second test,
guest memory peaked at 256,000,000 bytes and the guest kernel killed the
allocating child. Neither host cgroup had an out-of-memory kill. The neighboring
guest produced 49 or 50 heartbeats with a longest observed interval of 105 ms.
These short samples cannot establish sustained overhead or qualify other
sizes. Neither test ran customer code or PostgreSQL.

[Issue 30](https://github.com/nmt-solutions/nmt-paas/issues/30) still
needs a supported reviewed pin, the complete profile matrix, containment,
overhead and recovery evidence. Usable storage and PostgreSQL bypasses
remain open under [issue 32](https://github.com/nmt-solutions/nmt-paas/issues/32).
Keep P05, P07 and P09 gated. Never copy test reports into a real approval.

Deploy `20261223080430_bounded_executions`, the SDK, native manager and
console together. The only payload here is the NMT diagnostic. It never
loads repositories, registry images, persistent service data, application
secrets or arbitrary commands. It uses the selected service, task, hook or
coordinator-only build reservation. Database and maintenance requests are
excluded. The VM check does not deploy or serve an app, submit a task, run
BuildKit or activate any workload provider.

## Customer workflow in the isolated console

Under **Projects → Hardware**, choose a verified size, save and request a
[start](resource-starts.md). After reservation, **Start VM check** uses the
saved size for at most two minutes, capped at the plan's shorter hook limit.
**Execution details** ties the operation to its guest boot and temporary
volume. **VM running** is a node observation. The service itself remains
stopped. **Inspect** obtains new evidence. **Stop VM** requests exact cleanup.
A failed check can report **Cleaned up** only after confirmation.

The handoff repeats owner, environment, service, profile, allocation, account,
inventory, signed preflight, withdrawal and freshness checks under the same
locks used for reservation. Exclude only this owner's exact reservation from
competing holds. Require P07 for the diagnostic's separate filesystem and
P05 for builds in addition to P02/P03. Reserve enough unspent milli-CU-ms
for the entire check alongside other issued holds. Decline checks spanning
the next UTC month. No diagnostic usage is booked or new grant issued by
the execution itself. [Lease renewal](execution-recovery.md) cannot extend
this diagnostic limit. Production metering remains separate.

Before sending a start, commit independent execution, volume and operation
UUIDs in the same row as the capacity hold. No transaction spans node I/O.
A later operation supersedes earlier responses. Ordinary cancellation,
resize, duplicate starts, retirement and initialization cannot free the
issued hold. After a lost reply the owner can inspect or stop the same
identity. While admission is enabled, the console requests cleanup at
expiry. Unconfirmed cleanup requires recovery. Revocation, loss of management or a missing
receipt leaves the reservation held. Preserve the ledger and node journal
for independent recovery if the node is revoked. Never unblock a hold by
changing the row or replaying a start.

## Private native installation contract

Use only a **separate disposable approved Linux amd64 KVM runner**.
Follow [node enrollment](node-enrollment.md) and the
[private transport contract](scoped-node-operations.md). Keep the node
receipt key, management signing key and ephemeral guest keys separate.
Only the authenticated Go listener handles `POST /api/v1/node/executions`.
Each grant binds its command and identity to the one-use transport challenge.
The node signs `nmt-execution-v1`, LF and the exact report. The SDK requires
the enrolled public key, matching command and explicit cleanup proof.

Prepare the following only after separate host approval. Provisioning is
outside this endpoint. Never provision this workstation as the target.

1. Build the static guest payload from `apps/node-manager` on the approved
   build runner with `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -o nmt-check ./cmd/nmt-check`.
   Independently review and install it at `/opt/nmt/bundle/nmt-check`.
   Use the pinned containerd and Kata paths documented for preflight plus
   `/usr/local/bin/ctr` from the same containerd release. Review the exact
   Kata configuration for runtime-rs, bundled QEMU, virtio-fs, guest
   overhead, private namespaces and disabled annotation overrides.
2. The native manager needs systemd, cgroup v2, full process visibility,
   loop-backed ext4 and authority to create its private transient units,
   mount and remove its own disposable disks. Reserve `nmt-check-*.service`
   exclusively for this installation. Create `/var/lib/nmt/capacity/checks`
   on the dedicated capacity filesystem and `/run/nmt` as private manager
   directories. Protect these and all binary/config paths against changes.
   Use a minimal dedicated containerd v3 config at
   `/etc/nmt/execution-containerd.toml` with no imports, other listeners,
   shared sockets, CRI, host networking, external plugins or shared state.
   The adapter supplies a fresh root, state and socket. Do not give a
   general console process access to these facilities.
3. An independent host review supplies `/etc/nmt/executions.json` with
   lowercase hex SHA-256 fields `bundleDigest` (the enrollment inventory),
   `probeDigest`, `ctrDigest` and `configDigest` (the dedicated containerd
   config). List the accepted gate IDs in `passed` and only independently
   measured combinations in `profiles`. Each entry has exactly the fields
   of `executionLimits` in the [Go contract](../apps/node-manager/execution.go).
   Match workload class, exact decimal workload bytes and millicores,
   physical hold including overhead, filesystem reserve, PID, FD and log
   ceilings. Absent or mismatched approval cannot launch a guest.
4. Each check uses a separate private containerd under a systemd CPU,
   memory, zero-swap, task, FD and lifetime ceiling before the shim boots.
   No network binding is attached. Host inspection checks cgroup values,
   open-file limits, the exact shim ID, QEMU parent, pinned kernel and
   image, and KVM VM descriptor. The fixed OCI spec uses an unprivileged
   UID, no capabilities, no new privileges and a read-only root. Workload
   RAM rounds up to pages. A dedicated preallocated ext4 image bounds
   total storage. The only writable data file has the exact requested
   length and hard file-size limit. This is disposable diagnostic space.
   No data volume is attached or retired. Stdout and stderr are discarded,
   so retained log bytes and rate are zero. This does not test future
   customer log delivery.
5. The pinned guest checks its CPU quota, memory, native PID controller,
   FD and file-size limits, last usable byte and rejection beyond the
   volume boundary. It signs fresh execution and volume proofs with a key
   generated inside that guest. Only its public identity leaves the guest.
   A local deadline and the unit's independent lifetime bound execution.
   Cleanup checks exact unit ownership and absence, residual processes,
   mounts and loop backing. Keep the journal's scope and terminal records
   across restarts. A missing marker, conflict or unverifiable cleanup
   requires independent reconciliation.

## Verification

Run `npm run test:console` and `npm run test:node` from the root. With a
private loopback PostgreSQL test database, run `npm run test:capacity --workspace web`
and `npm run test:auth --workspace web`. Run `go test ./...` and
`go vet ./...` in `apps/node-manager` on a compatible approved Linux builder.
The default tests never run the native guest.

### Separate real-guest acceptance

This explicit suite requires an independently approved empty test runner
with headroom for **two** Free frontend guests, the normal preflight canary,
a dedicated tunnel and a synthetic management identity. Isolate the runner
from all other schedulers. The loopback test database has no knowledge of
other allocations. Limit the tunnel to preflight and execution routes. Only
the isolated console copy can request this diagnostic. Keep the deployed
console closed.

On the separate management test machine supply the private tunnel connection
and signing credential from the scoped-node instructions. Provide the real
reviewed profile evidence as `/etc/nmt/check-hardware.json` with only the
Free frontend size. Provide `/etc/nmt/check-runner.json` with
`purpose` equal to `disposable-two-guest-check`, `nodeId`, `ownerId` (operator),
`hostId`, `publicKey` and `bundleDigest` from the independent registry.
After building the SDK and database, run from `apps/web`

```sh
npx playwright test -c test/kvm/playwright.config.ts
```

The journey obtains a fresh signed preflight and drives both checks through
the real console. It records distinct execution, boot and volume IDs,
rechecks the second guest after the first stops and requires signed cleanup.
Keep the runner quarantined on any failure. Audit the journal, units, mounts,
loop devices and process inventory on the runner before reuse. Retain UTC
timestamps, resource identities, exact digests, cgroup readings, pressure
samples, neighboring guest responsiveness and cleanup evidence. This
bounded integration cannot substitute for the independent P02/P03 stress
matrix, sustained log and storage tests, recovery tests or release review.
