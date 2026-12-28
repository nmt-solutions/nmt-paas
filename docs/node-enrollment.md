# Private node enrollment

## Approved acceptance boundaries

- The primary [browser journey](console-status-and-logs.md) signs an operator
  into Admin, checks the owned inventory, verifies identity, enrolls a node,
  checks what happens when status updates stall, rechecks failed and
  recovered capacity and reloads after revocation. Its private provider
  and database cannot establish real machine readiness.
- The operator API and disposable PostgreSQL exercise current ownership,
  concurrent bootstrap, lost responses, stale evidence and in-flight
  revocation. They cannot establish how the result is presented.
- The SDK and private HTTP contract exercise scoped signatures, invalid
  claims, replay and transport failure against a loopback node. They do
  not prove private network deployment or measured hardware limits.
- The Go adapter contracts exercise the node's local credential, a
  restricted request, private peer selection and disposable probe resources.
  Setup tests check that no shared workspace receives the node's signing
  key. These checks cannot prove real KVM, guest isolation, quota
  enforcement or provider activation.

## Enroll and withdraw capacity

Apply migrations through `20261227161142_workload_node_admins` before
deploying the console. The registry starts empty. Operators with
`nodes:manage` use **Nodes**. Administrators can also use **Admin**.
Both paths require MFA and [recent verification](console-sessions.md)
for changes.

An inventory administrator registers the verified owner's WorkOS ID in
`WorkloadNodes.ownerId`. To share this node, insert its UUID and the second
verified operator's WorkOS ID in `WorkloadNodeAdmins`. Grant the console
only SELECT on the assignments table. A role by itself grants no inventory.
Remove the assignment to withdraw access, including completion of a pending
check. Both operators can enroll, check, drain and resume this node. Only
the owner can revoke it. Signed requests always use the original owner ID.
Keep staging IDs out of the production registry.

1. In **Workload nodes**, check the name and UUID under **Node
   details** against the approved inventory. Select **Enroll**. The console
   exchanges a single-use grant directly with the host. The operator never
   handles the grant or the node's private key.
2. **Enrollment unconfirmed** means there is no accepted identity proof.
   Check the tunnel, pinned identity and manager installation before retrying.
   A verified identity with a failed health check stays enrolled without
   capacity. Correct the indicated problem and select **Check again**.
3. **Preflight passed** shows physical headroom after the catalog's node
   floors and percentages. CPU counts physical cores. Memory excludes swap
   and is capped at available memory. Disk safety space is subtracted from
   available bytes. The display rounds down to hundredths of a decimal GB.
   Every new probe immediately withdraws the old advertisement. Reports
   expire two minutes after the request started, using database time. An
   active Admin view polls every 2.5 seconds for changes. If status updates
   stall for ten seconds, the console hides capacity until it can refresh.
   Refreshing the page reads the last result without contacting the host.
4. [Drain](node-recovery.md) withdraws placement and requests verified
   stops. Resume requires an empty reservation list and a new preflight
   before the node can advertise capacity.
5. **Revoke** permanently withdraws this identity, including pending approval.
   It wins against in-flight probes without waiting for the remote machine.
   Close the private tunnel and retire the key separately. This action
   neither stops nor fences existing work. Never reuse a reservation on
   this basis.

These observations do not reserve resources, change [profile eligibility](service-hardware.md),
provide isolation evidence, activate providers, or permit public workloads.
Each operator can enroll multiple independently approved hosts. Admin shows
each host's last preflight and current reservation count, including holds
awaiting cleanup. See [private node placement](private-node-placement.md)
for per-node connections and assignment. The Express compatibility listener
has no authority to report hardware. There is no public advertisement,
provisioning or host configuration endpoint.

## Private installation

For a planned [existing host](existing-host-enrollment.md), use the
provisioner's local approval and journal in place of the manual identity
file and registration below. Both paths require the same signed preflight.

Run the Go manager natively on a separate approved Linux x86_64 host.
The unprivileged Compose container lacks the host evidence. Never give it
host namespaces or additional devices to force a pass. Follow the
[private transport instructions](scoped-node-operations.md#private-transport)
with a dedicated, mutually authenticated tunnel to loopback and a unique
management signing pair. The node receives only the management public key.
Use a separate, locally generated Ed25519 key for signing node receipts.

A trusted administrator independently verifies the physical asset, installed
bundle and operator account. Protect provisioning files and parent directories
from workloads and ordinary console writes. Keep working copies of private
keys out of databases, logs and images.

- Supply `NODE_RECEIPT_SIGNING_KEY` only to the native node manager at
  runtime. It is the standard base64 encoding of the node's 32-byte Ed25519
  seed. Keep it out of the shared workspace environment. Never reuse
  a seed across nodes or supply the management signing key to a node.
- Supply `/etc/nmt/preflight.json` with exactly three strings. `nodeId` is a
  fresh lowercase UUID. `ownerId` is the owning operator's WorkOS user ID.
  `networkPeer` is an approved **separate** private IP and port 443, with
  brackets for IPv6. Addresses assigned to the node itself are rejected.
  The peer must complete a TLS 1.3 handshake with an
  IP certificate trusted by the manager. A [private peer](production-release.md#private-preflight-peer)
  uses a dedicated certificate. Other installations use system roots.
  No URL, DNS lookup, redirect or application request is involved.
- Register one row in `WorkloadNodes` with `id` and `ownerId` matching the
  local approval, a short `name`, and three lowercase hexadecimal fields.
  `hostId` is SHA-256 of the trimmed 32 ASCII characters from the unique
  machine ID. `publicKey` encodes the 32 raw Ed25519 public bytes.
  `bundleDigest` is the independently reviewed installation digest below.
  Restrict the console role to reading and updating operational columns.
  Keep registration, deletion, truncation and DDL privileges separate.
  A trigger protects ownership, pins, enrollment and revocation. Never
  clone machine IDs or derive approvals from an incoming report.

## Host checks

Use the [accepted baseline](adr/0006-use-kata-containerd-qemu-for-public-workloads.md)
and catalog revision 2026-11-07.3. Review and pin the complete software
inventory, including resolved Kata configuration, guest kernel and image.
The single line in `/etc/nmt/runtime-versions` for this release is

```text
containerd 2.4.2 / Kata 4.3.1 runtime-rs / bundled-qemu 11.0.1 / BuildKit 0.34.2 / Node 26.13.0 / PostgreSQL 18.6
```

Calculate SHA-256 over the concatenated GNU `sha256sum` text lines for
the following absolute paths in order, using lowercase hex, two spaces,
path and LF per line. The last three files are inert copies of reviewed
payload binaries. Independently verify their versions and provenance.
Changing any file, even with unchanged version text, invalidates the pin.

```text
/etc/nmt/runtime-versions
/etc/containerd/config.toml
/etc/kata-containers/configuration.toml
/usr/local/bin/containerd
/opt/nmt/bundle/containerd-shim-kata-v2
/opt/kata/bin/qemu-system-x86_64
/opt/kata/share/kata-containers/vmlinux.container
/opt/nmt/bundle/kata-containers.img
/opt/nmt/bundle/buildkitd
/opt/nmt/bundle/node
/opt/nmt/bundle/postgres
```

The release owns both the Kata shim and guest image. Changing the pair or
its paths requires a new bundle digest. Keep the host's distribution files
in place for other users of Kata.

An independently reviewed, already running Kata canary named
`nmt-preflight` is required. Its supervisor publishes the PIDs only after a
guest check confirms the restricted identity, half a CPU, 256 MB of memory,
128 tasks, 1,024 open files and no active guest swap devices. The host
also enforces a zero swap limit. The main guest process repeats that check
every five seconds and exits if the limits drift. The supervisor keeps decimal PIDs in
`/run/nmt/preflight-shim.pid` and `/run/nmt/preflight-qemu.pid`. The manager
checks the containerd socket peer, running executable identities, the shim's
`-id nmt-preflight` argument, parent relationship, live QEMU state,
the pinned kernel at `/opt/kata/share/kata-containers/vmlinux.container`
or its exact resolved path, and open descriptors for the reviewed guest
image and a KVM VM. The [canary supervisor](../scripts/production/canary.py)
withdraws both PID files when the monitored identity changes or the task stops.
It checks virtualization flags and unified cgroup controllers and rejects
finite CPU or memory limits in the manager's ancestry. Provide only the
required local visibility and device access. KVM API 12 must create and
close an empty VM handle. The probe opens the vhost and tun devices,
launches no process and attaches no guest disk or network.

Mount dedicated ext4 or XFS storage at `/var/lib/nmt/capacity` on a
different device from its parent. Preflight checks space and writes,
syncs and reads back one unlinked 4 KiB temporary file. The network probe
tests private connectivity only. Storage quotas, power-loss durability,
customer network policy and actual profile validation remain separate.

## Authentication and recovery

The management service atomically claims a revision, generates a random
challenge and clears the old receipt before any I/O. A signed, one-use
`POST /api/v1/node/preflight` grant binds the action, node, owner, machine
and challenge. The manager verifies its local identity and signs UTF-8
`nmt-preflight-v1`, LF and the exact report string. Only the pinned public
key can validate this receipt. This trusts an independently secured node
manager and OS. A compromised host needs revocation and incident response.

Only the active challenge can commit once within 20 seconds. A restart
cannot restore a spent grant. After interruption, reload and wait for
the pending check to expire before retrying with a fresh challenge.
The management service revalidates persisted evidence on each read.
Reconcile revocations independently before restoring a database backup.

Run `npm run test:console`, `npm run test:node` and
`npm run test:auth --workspace web` with a disposable loopback
`AUTH_TEST_DATABASE_URL`. Run `go test ./...` and `go vet ./...` from
`apps/node-manager` on Linux amd64 for the collector fixtures.
