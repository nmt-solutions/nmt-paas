# Placing work on private nodes

## Approved acceptance boundaries for Story 65

- The primary Chromium journey uses separate operator and customer sessions.
  Enroll a second node, inspect capacity and placements after reload, and
  follow an unchanged job release through an expired advertisement, execution
  and account usage. Two independent loopback managers show where work ran.
  They cannot establish real host readiness or concurrent database behavior.
- The project and execution APIs against disposable PostgreSQL exercise
  competing reservations, per-host limits and evidence, disk affinity,
  stale authority and owner isolation. They do not establish presentation.
- The signed SDK, manager, broker and private network contracts check
  independent identities, exact destinations, scoped content and refusal
  before disclosure. They cannot verify a deployed tunnel or VM isolation.

Deployment requires separate authorized access to another Linux/KVM workload
host and independent evidence for its installed bundle, sizes, limits and
private network. Public admission and provisioning remain closed.

## Management connections

Deploy the SDK, web and worker processes and Go managers together. Follow
[node enrollment](node-enrollment.md) separately for each approved host.
Use a dedicated encrypted tunnel with mutual authentication to the manager's
loopback listener. Keep both requests on that listener. Never expose a
listener or tunnel to a guest or browser.

Supply `WORKLOAD_NODE_CONNECTIONS` to every management replica through
private runtime configuration. It is a JSON array of connection records.
Keep it out of logs and shell arguments.

| Field            | Value                                                                             |
| ---------------- | --------------------------------------------------------------------------------- |
| `publicKey`      | The approved node's Ed25519 receipt public key, 64 lowercase hex characters       |
| `baseUrl`        | The approved loopback listener URL with the manager prefix `/api/v1`              |
| `signingKey`     | That connection's management Ed25519 private key in base64 DER PKCS#8             |
| `provisionerKey` | Separate provisioning key for approved bootstrap requests, when required          |
| `cloudflare`     | For the Vercel connection, an object with `origin`, `clientId` and `clientSecret` |

For the [production tunnel](production-release.md#workload-tunnel), keep
`baseUrl` equal to the enrolled `http://127.0.0.1:18082/api/v1` and set
`cloudflare.origin` to exactly `https://workloads.nmtsolutions.in`.
The SDK sends Access headers on both requests and verifies the signed
challenge before sending any workload data. It refuses redirects, other
destinations and incomplete credentials. An Access error never falls back
to a local connection. Direct loopback clients omit the entire `cloudflare`
object and use their existing private transport.

Use distinct listener addresses, management keys and receipt keys. Install
only the matching management verification key on each manager. Keep the
source broker key separate. Existing deployment and source broker operations
retain their own [connection settings](scoped-node-operations.md#private-transport).

For preflight, executions and task exchanges the directory replaces the
single `API_BASE_URL` and `NODE_SIGNING_KEY` pair. Without a directory, a
single private installation can continue to use that pair. Both modes
require the same peer proof. An invalid directory, missing mapping, failed
proof or redirect stops delivery. No request tries another host.

The SDK sends a random 32-byte lowercase hex `NMT-Nonce` on HEAD. The
manager returns the usual one-use challenge and an `NMT-Peer` signature
from its receipt key. Sign the UTF-8 strings `nmt-peer-v1`, nonce,
challenge and exact request path, joined by LF without a trailing LF.
Encode the signature as unpadded base64url. Management verifies it against
the enrolled key before sending any grant or payload. The manager verifies
the management signature and scope as usual.

## Placement and accounting

Use **Admin → Workload nodes → Enroll** and verify the second host.
Preflight shows physical headroom at the last check. Reservations include
unissued holds and uncertain executions. Counts reveal no customer identity.
Refresh each node before the two-minute advertisement expires. A failed
probe immediately withdraws the previous advertisement.

Review [measurements](resource-starts.md) for each host, installed bundle,
workload and size. The console lists a shared size once. Under the owner
lock the scheduler locks matching hosts in ID order. It checks the signed
receipt, platform reserve, inventory, retained disks, Free pool and
competing holds separately on each host. It selects the first complete
fit and rechecks freshness at the write. The owner's slot, storage and
compute limits apply across all hosts. Signed usage stays with that owner.

A build and a task can use different hosts. The private image broker checks
the authenticated listener against the assigned node, the exact issued
command, publisher evidence, release pin and image digest
before and after reading content. Only verified content crosses the bridge.
Task input and results use the selected execution's boot and credential.
No guest needs a registry or object-store key. An issued command, retained
volume or database writer cannot move to a spare. Every PostgreSQL size
and each intermediate scaling step must fit the writer's own host.
Uncertain execution retains capacity until independently reconciled.
Follow [node recovery](node-recovery.md) to drain a host or handle a
partition, unexpected reboot or revoked identity.

## Private service traffic

Trusted infrastructure must supply both execution attachments with node,
execution, boot and generation identifiers. Provision mutual TLS 1.3
outside each guest with an exact DNS SAN of
`<execution UUID>.<node UUID>.nmt.internal`. Verify the source and both
IPv4 and IPv6 destination sockets before forwarding data. Recheck the
live placements, common owner, project, production environment, exact
service pair, port and [binding](private-service-bindings.md) throughout
the connection. A grant change, expired lease or revoked endpoint closes
the stream. No customer address selects a host.

## Disposable verification

From `apps/web` use a disposable loopback `AUTH_TEST_DATABASE_URL` and
the console test prerequisites. Run the placement journey with
`npx --no-install playwright test test/console/private-placement.spec.ts --workers=1`.
Run `node tests/run-auth-workflows.mjs` separately for each of
`tests/resource-starts.test.ts`, `tests/auth-workflows.test.ts` and
`tests/task-execution.test.ts`. Run `npm run test:node` at the root and
`go test ./...` in `apps/node-manager` on a supported test machine.
These fixtures do not install real tunnels or establish host readiness.
