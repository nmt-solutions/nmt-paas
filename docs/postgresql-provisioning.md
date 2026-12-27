# Managed PostgreSQL

## Approved acceptance boundaries

- The primary Chromium journey uses Projects, a fresh owner and synthetic
  hardware evidence. Provision without an app, reconnect after reload, change
  external access and observe actual SQL and denied sessions. This cannot
  establish physical isolation or production networking.
- The authenticated project API and disposable PostgreSQL exercise races,
  owner and environment checks, stale commands, shared capacity, retained
  data and cleanup. These checks cannot verify presentation.
- The signed execution SDK and native adapter check image, engine, writer,
  lease and cleanup identities. Synthetic receipts cannot establish a real
  mount, measured limits or a verified image.
- Dedicated loopback PostgreSQL and the private and external connection
  adapters check SQL privileges, TLS, peer address, live revocation and
  failure behavior. These checks cannot verify a real guest or provider.

Keep public workload admission closed. Real acceptance depends on #64 and
its prerequisites on the separate approved Linux host.

## Owner workflow

1. In Projects, create a project with Database as its only service. In Hardware,
   save a measured size and request a start. Once reserved, choose Provision
   PostgreSQL. The database shares the owner's compute allowance and aggregate
   storage limit. A reservation alone grants no SQL access.
2. When running, use the private host shown in Hardware on port 5432. Verify
   its TLS certificate, connect to `postgres` as `nmt_consumer` and use Show
   password for the consumer credential. Objects are created in `app`.
   For another service in the same production environment, allow the specific
   database in Connections and supply its consumer credential separately.
3. External access starts off. When an approved endpoint exists, enter up to
   32 individual IPv4 or IPv6 addresses and enable it. Ranges, hostnames and
   wildcard addresses are rejected. Use the displayed external hostname
   with certificate verification. Changing the list or disabling access ends
   existing external sessions. Stale edits require a refresh.
4. [Idle suspension](postgresql-idle.md) closes idle clients. Reconnect on
   the same endpoint using the same credentials to wake the database.
5. Stop database retains its volume. Request another start and choose Start
   database to use the same disk and credentials with a fresh execution and
   external access off again. A lost reply holds hardware and blocks access.
   Inspect the original execution before taking further action. Retirement
   blocks access immediately and retries unconfirmed cleanup without erasing
   the retained data.

## Deployment boundaries

- The catalog pins 18.6. The image digest in `apps/web/src/config/postgresql.json`
  is the OCI index recorded for `docker.io/library/postgres:18.6-bookworm` in
  the 2026-11-16 actual-host image inventory. The shipped review is disabled,
  has no evidence and specifies no external domain. Approval needs public
  workload admission, matching measured hardware, review of P02, P03, P04,
  P07, P08, P09, P11, P12, P13 and P15, and a matching independent node
  profile, image and broker digest.
- Install `PostgresAccess` from `packages/database/database/secret-custody.sql`
  in the independent custody database before enabling this path. On an existing
  installation apply just the new table definition. Its primary key binds
  the external policy to one consumer secret and execution. Retain versioned
  denials outside application restores. Existing application tables carry the
  execution details and two separate encrypted credentials. The normal
  secrets API cannot list, check or modify either reserved identity.
- The approved Linux broker must provide an exclusive owned volume matching
  the signed scope, quota, protected bytes and lease. Use `/data/pgdata`
  on that mount, with the fixed PostgreSQL binary and a read-only image.
  Initialize only a new volume. A restart needs the prior signed detach,
  same node, image, storage size and protected SQL volume marker. Never
  initialize a missing or unreadable retained cluster as a substitute.
- The private broker invokes `initializePostgres` with the original start
  command and certificate-verifying TLS clients for the dedicated cluster.
  Use a one-time bootstrap credential only on first initialization. Limit
  `pg_hba.conf` to two allow rules for SCRAM over TLS on database `postgres`.
  Give `postgres` and `nmt_consumer` distinct single source addresses
  (IPv4 /32 or IPv6 /128). Both must match the observed SQL connections.
  A wider rule blocks readiness even after a restart. Stop the database,
  correct the rules and retry with the retained volume. Readiness also
  requires signed guest observations.
  Keep the management connection, private keys and bootstrap material out of
  guest application configuration, logs, command arguments and customer APIs.
- Run `postgresGateway` outside the guest. Bind the endpoint to the owner,
  production environment, service and retained volume. Revoke each writer
  capability on detach. Only the consumer socket can be opened. The private name is
  `<service-id>.postgres.internal`. The optional external name is
  `<service-id>.<approved-domain>`. Use the direct TCP peer address. An HTTP
  route, forwarded header or client-supplied identity cannot grant SQL access.
  The gateway forwards TLS end to end for running databases. A connection
  that wakes the database uses [two verified TLS connections](postgresql-idle.md).
  The gateway rechecks authority every 500 ms and drops sessions on denial,
  lost authority or failed checks.

## Disposable verification

Run `npm run test:postgres --workspace web` with Chromium, OpenSSL and
PostgreSQL 18.6 tools (`initdb`, `pg_ctl`, `postgres`) on the executable path.
Use an unprivileged account with IPv4 and IPv6 loopback. The test starts its
own temporary cluster, uses synthetic credentials, a disposable certificate,
a copy of the console and separate application and custody stores. It needs
no provider account or existing PostgreSQL server. Screenshots, video and
traces are off for the credential journey.

This exercises native PostgreSQL over loopback. The pinned Linux image,
broker mounts, quota enforcement, guest isolation, network attachments,
external certificates and real host evidence still need acceptance on the
approved machine. No live endpoint is configured here. See
[PostgreSQL storage](postgresql-storage.md) for the broker contract,
quota checks and pressure tests. See [PostgreSQL resizing](postgresql-resizing.md)
for fixed and automatic size changes. [Encrypted backups](postgresql-backups.md)
describes the additional, separately gated replication rule and private
broker setup.
