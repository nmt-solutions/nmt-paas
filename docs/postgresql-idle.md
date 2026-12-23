# PostgreSQL idle suspension

## Approved acceptance boundaries

- The Projects browser journey checks the saved idle setting, durable stop
  reason, SQL reconnect and retained rows, denied wake and an unchanged
  sibling. Disposable hardware cannot prove real isolation.
- Catalog policy tests cover plan limits and fixed sizes. They cannot
  establish hardware availability.
- The authenticated service API and persistent start and recovery workflows
  check current ownership, concurrent transitions, stale requests, lost
  replies, capacity and settlement. They cannot prove physical termination.
- The private broker and gateway exercise real PostgreSQL sessions, TLS,
  authentication, activity, transaction safety and reconnection on loopback.
  These checks cannot verify networking or storage on the approved host.

Public activation remains closed. Real acceptance depends on #66 and its
prerequisites, including the separate Linux host.

## Owner workflow

Open Database hardware in Projects. Free suspends after 5 idle minutes.
Starter and Pro default to 5 minutes and can stay running. Enter a custom
timeout in seconds, with a minimum of 300 on Starter and 60 on Pro.
A fixed size above 16 CU stays on. Saving a setting does not change
another service or its size.

Idle client connections close on suspension. Active statements and open
transactions keep the database running. Reconnect using the same private
host, port, database, user and password. Allow for startup time. An explicitly
enabled external address list carries over on idle wake. You can withdraw
external access while suspended. **Stop database** prevents automatic wake
and a later manual start begins with external access off.

If the console shows **Recovery required**, inspect the original execution.
An uncertain start or stop keeps the reservation and denies connections.
After confirmed termination the owner pays only for the signed running
duration, including the idle interval. The retained volume still counts.
If that charge exhausts the grant, the database records a quota stop.
Request a start after restoring the allowance.

## Broker and gateway

Share one `PostgresActivity` between the writer's `initializePostgres` call
and its gateway attachments. Monitor authenticated PostgreSQL sessions and
statement state on the existing management connection. Failed logins,
console polling and broker probes do not renew the idle timer. A new
monitor starts a fresh idle interval. Pause client input before the final
activity check. A settings change, stale lease, missing observation or
storage warning prevents an idle stop.

Keep the listener bound across writer changes. Restore its scope and
volume from trusted attachment metadata after restart. Only a confirmed
idle stop can start a successor. The claim checks the original writer,
signed detach, peer, credentials, current plan, budget, verified capacity
and storage on the same node. It cannot leave a queued start. Operator
intervention, manual stop, retirement and recovery holds block wake.

On a cold connection the trusted gateway presents the endpoint certificate
and requests the consumer password inside TLS before committing a start.
Clients must verify the endpoint and support PostgreSQL v3.0 password
authentication over TLS followed by the cluster's SCRAM exchange. The
gateway verifies the writer's private certificate on a separate TLS
connection before forwarding the startup packet. Provision the certificate,
private key and trust roots independently of the sleeping writer. Protect
them like the broker's other credentials. The browser journey uses node-postgres.
A separate loopback check used libpq 18.6 with `sslmode=verify-full` to read
the same committed row before and after an idle stop. Verify client
authentication policies and certificates on the approved host before activation.
