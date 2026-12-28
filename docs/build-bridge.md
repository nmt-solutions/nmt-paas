# Isolated builds and private images

The management VM handles GitHub, the source directory, signing and GHCR.
The host starts a separate Kata VM per build. A customer build has no
network route, SSH key, container daemon socket or registry credential.

## Build provisioner candidate

Preparation compiles a separate [Linux provisioner](../apps/node-manager/provisioner_linux.go)
and places it in the inactive release. The release runner never uploads that
candidate for activation. Only an independently pinned runtime can supply it.
This version handles builds only. It refuses application, job and database
requests. Leave production admission closed.

Run `unshare --mount --net --propagation private ./nmt-provisioner check-storage`
as root from the inactive release directory on the dedicated host. The check
needs the offline builder under `/opt/nmt/build/offline/guest` and the capacity
mount. It copies the candidate guest helper, prints the proposed builder root
digest, verifies all three disk quotas as the guest UID, seals synthetic
inputs and checks cleanup. It opens no management connection.

For review, compare the builder files, mapping helpers and base image with
the trusted source. The execution approval must bind `builderRootDigest`
to the measured tree, `releaseBrokerDigest` to the node manager and
`provisionerDigest` to the separate executable. Recheck the tree whenever
the guest helper or base changes. The storage diagnostic grants no permissions.

The provisioner checks the journal and broker handoff before accepting source.
It opens one private connection for the build. Only a journaled renewal
for that same execution can extend the host's five-minute connection limit.
The broker checks the control database 30 seconds before expiry. It needs
a confirmed heartbeat for the new lease, the original assignment and
current access to the same build inputs. A pending renewal leaves the old
cutoff in place. Neither side can reopen an expired session or exceed the
plan's build limit. Customer code cannot send lease updates.

After the guest reports a complete export, the provisioner freezes its
systemd unit and seals the scratch filesystem read-only.
The manager can still verify the bounded VM during publication. It stops the
unit before detach. Lost sessions require cleanup and a fresh reservation.

On December 28 the Linux candidate passed the 2, 10 and 20 GB quota checks.
A separate disposable Kata run used the QA base and the new guest helper.
It verified the guest boot ID, completed a Node build and sealed a 59,206,656-byte
archive with the guest frozen. This run did not test a signed customer
reservation, registry upload, image scan or application startup.

## Build lease checks on 2026-12-28

The Linux session tests on Maryam covered renewal, exact retries, a
different execution, expired authority and cancellation. A disposable
PostgreSQL rehearsal used an aged start and a simulated confirmed renewal.
The private broker kept a single transfer open past the first cutoff.
The bridge tests covered stalled replies, pending renewals and the plan
deadline. A signed host renewal during a real build still needs verification.

## Private image delivery

The [management bridge](../scripts/production/bridge.mjs) accepts one
start per SSH connection. An app or task must match the assignment and
published digest in the control database. The broker pulls with reader
access, then transfers the manifest, configuration and each distinct layer
in descriptor order. The [host receiver](../apps/node-manager/guest_transfer_linux.go)
checks the manifest against the requested digest and checks each blob's
size and SHA-256. It writes only digest-derived paths to a new OCI layout.
The index appears last. This step never unpacks a layer.

After the host confirms the exact execution and image, the broker checks
the assignment and secret versions again. Only then can it consume the
single-use input grant. The host seals a separate 4 MiB, non-swappable
memory filesystem read-only. It confirms the execution again before the
broker sends the final acknowledgment. An empty input set still requires
this exchange. A partial delivery needs cleanup and a fresh execution.

For a private rehearsal, start the [checker](../scripts/production/check-bridge.mjs)
as described below with `--guest 22.24.0`. Run the host build check once.
Wait for its successful exit and cleanup of all build mounts. While the
checker still listens, use the digest it printed for that run from the
inactive release directory on the host.

```sh
unshare --mount --propagation private ./nmt-provisioner check-guest "$image"
```

Use a private mount namespace and retain the host's loopback connection
to the management VM. Require success on both sides, a read-only input
mount and an empty rehearsal directory afterward. The checker supplies
only the just-scanned fixture and a random 32-byte marker. Its sequence
is zero and it has no customer assignment. The production broker rejects it.

### Private rehearsal on 2026-12-28

The Linux candidate verified a 60,859,392-byte Node.js 22.24.0 image after
an offline install, build and scan. The second connection returned only
the image and a sealed runtime marker. Both sides confirmed cleanup.
In a separate startup check, an unprivileged process unpacked the same
fixed, verified export for a second Kata VM. The service ran as UID 1000
and answered HTTP 200 with `OK` on loopback port 8080. Its host cgroup
peaked at 309,420,032 bytes. One sample cannot establish a profile.

The production provisioner still accepts builds only. The rehearsal did
not exercise a real signed service assignment, an approved image unpacker,
volume ownership, public ingress or automatic restart. Keep customer
admission closed until the serving path and independent checks pass.

## Choosing Node.js for an app or job

In **Source**, enter a version like `22`, `24.x`, `>=22 <25` or an exact
patch. Leave it blank to read `.node-version`, then `.nvmrc`, then
`package.json` → `engines.node` in the service root. The first setting
wins. An invalid or unavailable setting stops the build. Use an exact
patch to keep the same runtime on future builds. A range selects the
highest matching stable Linux x64 release when the build starts.
`lts/*` selects the newest LTS, and `node` or `latest` selects the newest
stable release. Without a preference, the cached default is Node 26.15.1.

The source digest covers the saved setting. The signed build request
repeats it, and the commit pins the repository files. Build history records
the version and the digest of the selected distribution or cached image.
Existing deployments, retries of an existing task and rollbacks keep their
published image. Host management tools retain their own version.

For other releases the management VM needs `/usr/bin/gpgv`, GNU tar and
HTTPS to `nodejs.org` and `raw.githubusercontent.com`. The broker checks
[Node core advisories](https://github.com/nodejs/security-wg/tree/main/vuln/core),
verifies signed checksums with a pinned [Node release keyring](https://github.com/nodejs/release-keys)
and checks the archive digest before reading the binary and license.
Only those two files enter the build alongside the service source. The
base supplies its own scanned npm and node-gyp. A version must work with
the project's build commands and SDK and pass the existing image scan.
Rehearse keyring updates before changing the pinned revision and digest.

## Installing locked npm packages

Commit a version 2 or 3 `package-lock.json` in the service root.
`npm-shrinkwrap.json` takes precedence. The default install runs
`npm ci --offline` in a fresh guest. A custom command must also work
offline. Private registries, Git dependencies and packages that download
additional files during installation need a different build input.

After the dependency scan, the management VM fetches public tarballs from
`https://registry.npmjs.org` and verifies each SHA-512 hash against the lock.
It never runs npm, follows redirects, reads project registry credentials
or unpacks the tarballs. Local packages and workspace links stay in the
source tree. Only the guest runs scripts. Both install and build commands
mount a fresh cache at `/tmp/.npm`. The cache stays out of the final image
and the guest cannot fetch missing packages.

The broker accepts a lockfile up to 4 MiB and up to 2,048 distinct downloads.
Each package is limited to 32 MiB and the combined downloads to 64 MiB.
The existing transfer, image and scratch limits still apply. Package
downloads have 45 seconds within the 75-second staging deadline. Staging
must finish before the reservation expires and before build secrets or a
guest lease are issued.

## Locked dependency check on 2026-12-28

The management VM scanned a version 3 lockfile, verified `picocolors@1.1.1`
and supplied the package to an isolated Kata build on Maryam. The build ran
`npm ci --offline` with Node 22.24.0 and imported the installed package.
The probe verified UID 1000, loopback-only networking and access to one
synthetic secret. The 60,859,392-byte sealed export passed layer and cache
inspection and the offline image scan. The guest and its scratch space
were removed. This rehearsal used a fixed app and made no registry writes.

## Selectable Node.js checks on 2026-12-28

The same candidate on Maryam passed these private Kata builds. Each
checked the running version, used a synthetic build secret, sealed the
export, inspected the cache and passed the offline image scan.

| Source setting | Resolved Node.js | Rehearsal          | Image bytes |
| -------------- | ---------------- | ------------------ | ----------: |
| `22.24.0`      | 22.24.0          | App build          |  60,857,344 |
| `24`           | 24.24.0          | Jobs SDK discovery | 109,542,912 |
| `26.13.0`      | 26.13.0          | Jobs SDK discovery | 114,246,144 |

Each job imported the packaged SDK without a secret mount and returned
the expected task ID, module and export. The candidate passed the 2, 10
and 20 GB storage checks. These tests used local dependency fixtures.
Customer reservations, publication and execution of these images still
require separate checks.

## Application image check on 2026-12-28

The broker and the private check share the [build instructions](../apps/web/src/services/publication/recipe.ts).
UID 1000 owns the source and receives read-only build secrets. Job
discovery runs separately without secrets. The original Debian and Alpine
images for Node 26.13.0 failed their scans.

The management VM sent a small app with a lockfile, no external packages
and one synthetic secret. The release helper ran `npm ci --offline` and
`npm run build` in Kata using the combined image store. The probe checked
the UID, secret access, loopback-only networking and absence of host daemon
sockets. The broker inspected the sealed archive and cache. The 59,770,880-byte
image passed the offline scan. This check did not fetch dependencies,
publish an image or start a serving VM.

## Rehearsal result on 2026-12-27

The management VM sent a fixed Node service and one synthetic build secret
to a disposable Kata guest on maryam. The build checked for the secret and
rejected non-loopback interfaces and container daemon sockets. The host
stopped the guest and remounted its output read-only before handing back
the OCI archive and exported cache. The broker inspected those files and
passed the verified blobs to Trivy in an OCI layout.

The 59,207,680-byte archive passed the offline scan. GHCR accepted a private
image with manifest digest
`sha256:41c8db96fddd6b3caaba19bf2860143ec8213b6f698effc4fb1f3d41d530d35d`.
The gateway pulled the manifest and every blob by digest. The temporary
package was deleted and its lookup returned 404. No test mounts, scratch
directories or guest units remained.

This check covered a fixed application on the rehearsal base. It did not
exercise a customer reservation, a GitHub push or a serving VM. The
original Debian base remains blocked by its scan.

## Registry

Run [the registry gateway](../scripts/production/registry-gateway.mjs) at
`/opt/nmt/source/registry-gateway.mjs` on the management VM. Use the
[systemd unit](../scripts/production/nmt-registry.service), a system group
`nmt-registry` and the root-only systemd credential
`/etc/nmt/ghcr-management.json`. Its fields are `login` and `token`.
Use a [classic package token](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#authenticating-with-a-personal-access-token-classic)
authorized for the organization. Publication needs package write access.
The service has no package deletion operation.

Only this service exchanges the management token with GHCR. The upstream
bearer can contain the original credential. Keep both inside the gateway.
The broker connects to `/run/nmt-registry/access.sock` using a dedicated
group. The gateway binds each random two-minute handle to one
`nmt-solutions/service-<partition>` repository and a reader or publisher role.
It hides upload URLs and never forwards credentials to the download CDN.
A server restart invalidates handles.

A disposable package passed private publication and pull by digest. The
gateway refused reader writes and cross-repository reads. Anonymous access
returned 401. Cleanup verified the exact test digest and confirmed the
temporary package was absent afterward. The shared management token remains
valid. This exercise establishes gateway enforcement. Independent provider
credentials and revocation testing remain separate acceptance items.

## Private build transport

1. Keep `/etc/nmt/bridge_ed25519` on the Linux host root-only. Pin the
   management VM host key under `[127.0.0.1]:18322` in
   `/etc/nmt/bridge_known_hosts`. Keep the VM forwarding rule loopback-only.
2. In the VM, create a dedicated system account and group named `nmt-bridge`
   with a root-owned home, no usable password and one root-managed authorized
   key. Limit the host public key with `restrict,from="10.0.2.2",command="/opt/nmt/tools/node /opt/nmt/source/bridge-relay.mjs"`
   for the QEMU user network. [The relay](../scripts/production/bridge-relay.mjs)
   has one fixed Unix socket. Install it and [the management bridge](../scripts/production/bridge.mjs)
   root-owned and read-only to service users. Copy the enrolled host's
   `node-receipt.pub` to the VM's root-only `/etc/nmt`.
3. The broker takes the peer identity from this credential and validates the
   execution through the existing private broker before sending files.
   Each connection is limited to one execution. For a build the host receives context and
   secret files into separate fresh tmpfs mounts, remounts them read-only
   and starts the guest. After stopping the guest it seals scratch read-only
   and transfers only the OCI archive and exported cache.
4. The management VM enforces its own path and byte checks. It accepts one
   build at a time, with a 120 MiB archive cap and 160 MiB exported cache cap.
   Larger plan sizes require capacity verification and a larger staging area.
   Any failed check stops publication.

## Administrator rehearsal

Use a fresh directory under `/opt/nmt/build` on the host and the root-only
directory `/var/lib/nmt/capacity/bridge` on the dedicated capacity volume.
Keep the existing preview and old build artifacts separate.

- Run [stage-builder.py](../scripts/production/stage-builder.py) with
  `<artifact-cache> <app-blobs>` for a fresh offline builder. The first
  directory supplies containerd and BuildKit. The second
  contains the linux/amd64 manifest, configuration and layers from
  `cgr.dev/chainguard/node` named by SHA-256. Its manifest pin is
  `6bfca7f9381ff28b8e2293246673223da0b47e49e187ffbc9b82418536b6a7b0`.
  In the same cache include [Wolfi libatomic 16.2.0-r5](https://packages.wolfi.dev/os/x86_64/libatomic-16.2.0-r5.apk)
  under its [installer SHA-256](../scripts/production/stage-builder.py).
  The official Node 26 binary needs this shared library.
  Verify the three repacked manifests by digest. The default app and job
  images share their Node layers. The third image omits Node and its ICU
  data and keeps the inventory of the installed OS and npm packages.
  That npm version supports Node `^22.22.2 || ^24.15.0 || >=26.0.0`.
  Other versions can use compatible project commands.
  Install the release-built `nmt-build` at
  `offline/guest/nmt/build` with mode `0555`.
- For an existing builder, run `stage-builder.py --stage-images <app-blobs> <fresh-output>`.
  Mount the new layout read-only at `/nmt/base` in a disposable guest.
  Repeat the storage and guest checks before reviewing the new root digest.
  Staging leaves the installed layout unchanged.
- Install [the Kata check](../scripts/production/build-guest.py) and
  [the host transfer](../scripts/production/build-link.py) in `/opt/nmt/build`.
  Use the pinned Kata runtime and its QEMU configuration. The check uses
  UID 1000, a separate network and cgroup namespace, a 2 GB scratch quota,
  guest-only mapping helpers on a host `nosuid` mount, and a bounded volatile
  overlayfs worker. The worker exports a complete local cache. No cache is
  reused. The host reserves filesystem overhead separately. Before boot,
  it measures the extent blocks on the new disk and runs an allocation as
  UID 1000. The complete allowance must fit and the next block must return
  `EDQUOT`. A full backing device fails this check.

  The December 27, 2026 rehearsal passed that boundary for 2, 10 and 20 GB
  volumes. The Free check also built the fixed Node application in Kata.
  The sealed image measured 59,207,680 bytes, passed the offline scan and
  left no build mounts or active guest. This checks a single allocation
  and one QA build. Admission still requires independent measurements of
  multi-file workloads, CPU, memory, process limits and recovery for the
  reviewed production runtime.

- On the management VM install the output of `packBridgeCheck` as
  `/opt/nmt/source/check-bridge.cjs`. Stop if the active broker already owns
  the socket. Run the check as a transient unit with `DynamicUser=yes`,
  `Group=nmt-bridge`, `RuntimeDirectory=nmt-link`, `RuntimeDirectoryMode=0750`,
  `PrivateTmp=yes`, `ProtectSystem=strict`, `NoNewPrivileges=yes`,
  `RuntimeMaxSec=300` and only `LoadCredential=node-receipt.pub:/etc/nmt/node-receipt.pub`.
  The [check](../scripts/production/check-bridge.mjs) accepts one fixed
  fixture. It has no database, GitHub or signing credentials. Use
  `--node 22` for a selected app version, `--npm 22.24.0` for a locked
  public dependency, `--guest 22.24.0` for private image delivery or
  `--job 24` to check SDK discovery.
  For jobs, build and pack `packages/jobs` and put the tarball
  beside the checker as `nmt-jobs.tgz`. Supply the lockfile-verified Effect
  tarball as `effect.tgz` there too. All four modes skip registry writes.
- To include the registry, first verify an unused, randomly generated
  `service-<64 lowercase hex digits>` package is absent. Add
  `SupplementaryGroups=nmt-registry` to this transient unit and pass only
  the hex digits as its argument. The check must pass inspection and Trivy
  before publishing. It reads back every blob and verifies its digest.
  Without the argument, it performs no registry operations. After the test,
  verify the private package name and exact digest before removing only
  that disposable package and confirming its absence.
- While the check listens, run `python3 -I /opt/nmt/build/build-link.py` as
  host root under a 285-second systemd deadline. Require successful exits
  on both sides, a measured manifest digest, a clean offline scan and no
  remaining guest, mounts, runtime socket or scratch directory. After any
  interruption, inspect running units and mounts before retrying.

The check cannot admit customers. Production still needs independent review
of the Linux provisioner, a full signed renewal and recovery rehearsal,
the serving guest handoff and a complete signed release with all
[acceptance checks](source-releases.md).
Do not install the rehearsal as the production provisioner or transport.
