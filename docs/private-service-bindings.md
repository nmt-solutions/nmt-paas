# Private service connections

## Approved acceptance boundaries

- The primary Chromium journey signs in, opens a production service in Projects,
  attempts a foreign selection, grants a single connection, reloads and revokes
  access. On a phone, the service, port and status stay visible while the
  owner can expand the last check for protocol details. This checks visible
  state and the real project API. It cannot prove concurrent write ordering.
- The authenticated project API and disposable PostgreSQL check owner, project,
  environment, service and port restrictions, stale changes and lifecycle locks.
  The API tests cannot prove network enforcement. A stalled verification
  write must leave a new connection unverified after a denial, even when the
  database becomes available again.
- The infrastructure adapter and isolated TCP peers check IPv4 and IPv6
  traffic for the backend and database ports, default denial, protected and
  foreign destinations, loss of authority and closure of existing connections.
  The database peer checks transport only. Fixtures cannot establish SQL
  access, Kata isolation, host routing or approval to activate workloads.

## Scope

**Projects → Connections** lists outgoing production access for a frontend,
backend or job service. The only destinations are a different backend on
TCP 8080 and the project's database on TCP 5432. Each is blocked by default.
The owner can revoke the grant without starting or stopping either service.
The server derives membership and port from the current definitions. A
version survives revocation so a delayed grant cannot reopen the connection.
The last check shows when both TCP handshakes succeeded for that grant.
It is historical evidence. It does not imply a running app or current health.

The [private TCP adapter](../apps/web/src/services/private-network.ts) runs
outside customer code. Its trusted inputs are the management policy store,
admission config, a dedicated source attachment, and individually provisioned
handles to service ports. Each attachment has a cancellation signal. The
ingress supplies the intercepted destination. Only exact virtual addresses
for a unique attached slot and the correct family and port can select a
handle. The adapter has no general dialer or DNS fallback. It checks both
families within ten seconds before forwarding any payload and rechecks
authority after the handshake. Verification writes use a transaction with
a 900 ms statement timeout. A cancelled request or withdrawn admission
discards the pending write before commit. Established streams check the same grant
version every 500 ms with a one-second database deadline. Failed checks
close both ends. A revocation commits immediately and existing streams
drain on their next check.

When either service has a workload placement, require both
[authenticated attachments](private-node-placement.md#private-service-traffic)
and recheck each execution on every grant read. A stale or missing peer
cannot fall back to an unplaced connection.

## Remaining acceptance

No real attachment is installed. The shipped workload gate stays closed and
the [bounded diagnostic](bounded-executions.md) stays networkless. The
browser fixture uses actual TCP on loopback with simulated intercepted
destinations. No attempted protected address becomes a host dial target.
Before activation, complete #52 and independently verify source attachment
identity, absence of any bypass route or host access, listener identity and
revocation on the approved separate Kata host. Retain P04's bounded guest
IPv6 address readiness check before payload start, including tentative,
duplicate and missing address failures. Run the dual-stack matrix there
from arbitrary guest code, including open connections and loss of authority.
Keep database credentials in management and out of guests and nodes.
