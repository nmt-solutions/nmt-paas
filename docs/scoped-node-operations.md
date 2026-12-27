# Private node operations

## Approved acceptance boundaries

- The primary Chromium journey signs in to Admin, verifies the operator,
  inspects a disposable test runtime, checks the pending stop and reloads
  the persisted result. It checks a foreign runtime, lost confirmation and
  surviving resources. The isolated console cannot establish hosted identity
  or real workload isolation.
- The management API and PostgreSQL exercise current ownership, unfinished
  deployments, stale selections, administrator verification and durable
  outcomes under contention. These checks do not establish how the result
  is displayed.
- The SDK and the Go and Express HTTP contracts exercise scoped requests,
  replay, missing credentials, malformed replies and transport failures.
  They do not establish private network deployment or node enrollment.
- A loopback Docker HTTP fixture exposes the effects on independently
  approved runtime identities and failures before and after a change.
  This does not verify a real daemon, Kata, capacity or public admission.

## Operator workflow

Apply the development migration `20261223053738_node_operations` and deploy
the console, SDK and manager together. Retire the old host bearer and remove
old listeners before allowing traffic. There is no compatibility fallback.

**Admin → Test runtimes** lists active, current production deployments in
[registered disposable targets](disposable-targets.md) for the signed-in
operator's own account. There is no default target. [Node enrollment](node-enrollment.md)
is independent of this approval.
The worker must finish deployment recovery and cleanup before controls
become available. A recorded container start alone is insufficient.
The existing initialization inventory is a necessary condition. A node
administrator must independently approve the full immutable ID with daemon
label `nmt.test-runtime.<target UUID>=<64 lowercase hex digits>`. Only use
a separately reviewed, pre-created test container. It must have matching
`nmt.owner-id`, `nmt.app-id`, `nmt.deployment-id` and
`nmt.artifact=runtime` labels. Require the `io.containerd.kata.v2` runtime,
no network, no privilege, no mounts and no devices or device requests.
These checks establish eligibility for this private test operation only.
They provide no evidence of guest isolation, capacity or hardware limits.

**Inspect** requests [fresh administrator verification](console-sessions.md).
**Stop** is available after a running observation. **Start** is available
after a stopped observation. The control plane checks the observed operation
ID again inside the app lifecycle lock and rechecks current ownership,
generation and target identity. A new request records the operator, operation
ID, action and an unknown outcome before calling the node. A unique revision
per runtime admits only one request for the same observation. No database
transaction spans that call. The node checks the daemon and container before
each change and inspects again to confirm the result. The console only accepts
a matching receipt. **Runtime details** shows the last request and timestamp.

A denied request cannot change the runtime. An interrupted process, partial
change, timeout, missing runtime or lost response can leave **Outcome unknown**
after reload. Inspect the same approved runtime again. Do not infer termination,
release capacity or automatically start a replacement from a failed request.
Retirement, a newer generation or initialization removes the old controls.
The operation history survives disposal. No deployment status, compute grant,
quota, workload gate or provider activation changes here.

## Private transport

Both implementations listen on IPv4 loopback. For a different workload
machine, provide an authenticated, encrypted, private tunnel between the
management connection and the node listener. For Compose the far end
must reach loopback **inside the manager network namespace**. The supplied
Compose project publishes no management port. Keep the tunnel inaccessible
to workloads and browsers. It must authenticate the remote endpoint and
preserve paths, headers and body bytes. A load balancer must keep the two
requests on the same listener. The repository does not provision that tunnel.

Use a distinct Ed25519 pair per node. Supply the private key to management
as `NODE_SIGNING_KEY` (base64 DER PKCS#8), and only the public key to the
node as `NODE_VERIFICATION_KEY` (base64 DER SPKI). Set `API_BASE_URL` to
the local tunnel address including `/api/v1`, using the literal loopback
address. Keep management files and signing credentials off the workload
machine. Replace any old full workspace environment copies and rotate
previously shared credentials separately. Never log grant headers.

For preflight, execution and task delivery, configure each
[private node connection](private-node-placement.md#management-connections)
separately. These routes also require a signed peer challenge. Existing
deployment operations still use the original management connection.

Supply the management connection and signing key at runtime. The console
build needs neither. The SDK validates both before contacting the listener,
including before it requests a challenge.

1. The SDK sends HEAD to the intended path. The listener returns 204
   with a random `NMT-Challenge`, valid for 15 seconds on that listener.
   The listener bounds the pending set and discards it on restart.
2. Sign UTF-8 `nmt-v1`, the challenge, HTTP method, path including the
   version, and exact JSON body (empty for GET), separated by line feeds.
   Send `Authorization: NMT <challenge>.<unpadded base64url signature>`.
   The verifier consumes the challenge once before executing. The SDK
   rejects redirects and never sends a reusable credential.
3. Use a fresh grant for reconciliation. A grant is transport authority
   for one request. The durable operation ID records its business outcome.

| Private route under `/api/v1`                            | Authority                                                                                                                    |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| POST `/node/operations`                                  | One inspect, start or stop bound to host, target, owner, app, deployment, runtime and operation ID. No execution parameters. |
| GET `/node/capabilities`                                 | Protocol version and supported operations only. Public workloads remain closed.                                              |
| GET `/logs/stream/:appId/:deploymentId`                  | Recheck labels and name, then stream by immutable ID. Tail 100, maximum 1 MiB of Docker frames and five minutes per request. |
| POST `/initialization/inspect`, `/initialization/remove` | Maintenance of the exact separately approved inventory under the existing daemon digest.                                     |
| POST `/apps/:appId/retire`                               | Reconcile recorded deployment IDs against the app's runtime labels.                                                          |
| POST `/deployments/queue`, `/deployments/publication`    | Deliver the existing owner and deployment identity. Workers still check current eligibility independently.                   |

GET `/health` is a process liveness check. There is no Docker resource
browser, generic deletion, host configuration, shell, file or MAAS endpoint.
The Go manager also accepts the [private preflight request](node-enrollment.md)
for independently approved hosts. The separate [existing-host bootstrap
route](existing-host-enrollment.md) requires its own provisioner signature
and an exact local approval. Public isolation evidence and distributed
fencing remain separate work.

Run `npm run test:console`, `npm run test:auth --workspace web` with a disposable
loopback `AUTH_TEST_DATABASE_URL`, `npm run test:node`,
`npm run test:runtime-logs`, `npm run test:initialization` and
`npm run test:queue`. Run `go test ./...` and `go vet ./...` from
`apps/node-manager` on a machine that permits the pinned Go toolchain.
