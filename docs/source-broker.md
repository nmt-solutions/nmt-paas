# Source build broker

The management VM on maryam owns the GitHub connection, staging directories
and signing keys. The workload manager uses its own private listener.
Customer code runs only in the approved build guests. Keep the management
VM and its disk out of workload storage and customer networks.

## Connections

| Caller                           | Destination                                             | Purpose                       |
| -------------------------------- | ------------------------------------------------------- | ----------------------------- |
| Vercel                           | `https://source-build.nmtsolutions.in/releases/context` | Authorize one selected commit |
| VM connector                     | `http://127.0.0.1:18083` inside the VM                  | Broker HTTP listener          |
| Operator via the pinned SSH host | `127.0.0.1:18322` on maryam                             | Key-only guest administration |

The Cloudflare Access application has a single **Service Auth** policy for
the Vercel source client. Use a separate token from SSH and workload
management. Require [connector validation](https://developers.cloudflare.com/tunnel/reference/origin-parameters/#access)
of that team's JWT and only this application's audience. Forward only the
exact hostname and `^/releases/context$`. Return 404 for every other route.
Keep the connector token in root-only `/etc/nmt/source-tunnel.token` inside
the VM. Install the [connector unit](../scripts/production/nmt-source-tunnel.service)
and check its local `http://127.0.0.1:21983/ready` endpoint.

Keep `RELEASE_BROKER_SIGNING_KEY` and `RELEASE_BROKER_CONNECTION` as
production-only Vercel secrets. The latter is one JSON object with `origin`
set to `https://source-build.nmtsolutions.in`, the [Access service token](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)
pair in `clientId` and `clientSecret`, and the broker identity's raw Ed25519
public key as 64 lowercase hex characters in `publicKey`. Do not set the
local test URL in Vercel. Rotate the Access pair before its expiry, verify
the replacement and then retire the old pair.

The broker signs the nonce, one-use challenge, request path and readiness
state. The SDK refuses to send repository details until it verifies the
signature and receives `ready`. The staged build and private release probe
require both a 403 for anonymous access and a signed ready response.

## Bootstrap

1. On the Linux host, create a root-only `/var/lib/nmt/source-vm`. Place
   [Ubuntu's cloud image and both signed checksum files](https://cloud-images.ubuntu.com/releases/26.04/release/)
   there along with [the VM unit](../scripts/production/nmt-source-vm.service)
   and [bootstrap script](../scripts/production/source-vm.sh). Run the script
   once as root with the administrator's **public** Ed25519 key on stdin.
   It verifies Ubuntu's signature, creates a 12 GiB sparse system disk and
   starts a 2 vCPU, 2 GiB KVM guest. It refuses to replace an existing VM.
   Pin the guest's SSH host key from its first boot console before login.
2. In the VM, install the verified Node and cloudflared binaries under
   `/opt/nmt/tools` and Trivy at `/usr/local/bin/trivy`. Use a dedicated
   unprivileged `nmt-advisories` account with write access only to
   `/var/lib/nmt/trivy` for the [database updater](../scripts/production/nmt-source-advisories.service).
   Run it once and enable the [timer](../scripts/production/nmt-source-advisories.timer).
   Scans are offline. The broker refuses new source fetches when the advisory
   data is older than 48 hours.
3. Use a root-only `/etc/nmt` inside the VM. Store the request verification
   key as base64 DER SPKI in `broker-client.pub`. Generate independent
   Ed25519 PKCS#8 keys in the VM for `broker-identity.pem`, `source.pem` and
   `publisher.pem`. Compare the last two public pins with
   [release settings](../apps/web/src/config/releases.json). Keep the private
   keys out of source control, the host manager and all customer guests.
4. Package the [broker entry point](../scripts/production/source-broker.mjs)
   using `packSourceBroker` from [the management packer](../scripts/production/pack-worker.mjs).
   Install the root-owned bundle at `/opt/nmt/source/broker.cjs` and enable
   [the broker service](../scripts/production/nmt-source-broker.service).
   When releases are closed, the broker reports `waiting`. Its service only
   receives the request verifier and peer key. A signed POST returns 503
   and attempting to reuse its grant returns 401.

## Before accepting builds

Use individual systemd credential mounts to run the bundled checks. They
do not start the listener or authorize builds.

- `--check-keys` checks the three independent signing keys, public release
  pins and scanner database freshness.
- `--check-databases` reads `database.json` with the enrolled production
  identity in `target` and application connections in `platform`, `control`
  and `secrets`. It verifies all three databases with read-only queries.
  Never use an owner or migration login.
- `--check-github` verifies `github.pem` against the existing `nmt-deploy`
  GitHub App and checks its repository contents permission.

See [the build bridge and registry](build-bridge.md) for the VM handoff,
offline base, credential separation and rehearsal. The root-owned
`/opt/nmt/source/bridge.mjs` exports `connect()` with `baseImage`, `jobBaseImage`,
`publishToken`, `pullToken`, `registryRequest`, `attach(prepare)` and `close()`.
The broker selects the application or job pin from the signed build context.
Stage the bridge and broker from the same revision. An absent pin blocks startup.
The tokens are local handles. Only the separate gateway talks to GHCR.
The bridge must bind the authenticated handoff before opening the listener.
Activation still requires the approved provisioner, an image handoff for
serving guests, verified base and the existing secret custody keys.

Install the [active credentials drop-in](../scripts/production/source-active.conf)
only with the approved release. Keep all [release checks](source-releases.md)
in force. Rebuild from the approved revision, verify the signed state and
exercise a real installation, exact commit, scan, guest solve, digest
publication and cleanup before admitting customers.
