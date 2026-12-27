# PostgreSQL storage

## Approved acceptance boundaries

- The primary Projects browser journey provisions the minimum database,
  checks measured usage, pressure and recovery after reload, and uses real
  SQL to check retained rows and sibling access. Its local hardware evidence
  cannot establish physical capacity or guest isolation.
- The authenticated console API exercises ownership and current writer
  identity for storage readings. It cannot establish physical enforcement.
- Disposable PostgreSQL 18.6 and its private broker exercise table, index
  and TOAST growth, explicit default placement, transactions, checkpoints,
  temporary files, retained WAL, rejection and recovery. Loopback tests
  cannot establish Linux filesystem behavior or a safe peak write rate.
- The execution and volume adapter contracts check hard limits, separate
  reserves and missing or mismatched evidence. Real enforcement and
  overhead measurements require the approved Linux host and P07/P09.

Public admission stays closed pending #65 and its prerequisites.

## What an owner sees

Open Database hardware in Projects. **Data usage** shows allocated table,
index and TOAST bytes against the saved size and gives the measurement time.
The minimum is 0.25 CU, 250 millicores, 1,000,000,000 bytes of RAM and
1,000,000,000 bytes of customer data. The last 8 KiB page can bring the
reading to 1,000,005,632 bytes. The partial page uses platform overhead.
The separate system and recovery reserve is at least 2 GiB. Both hardware
and compute usage still count against the owner's shared limits.

At **Data full**, reads and cleanup remain available. Inserts and updates
can fail with SQLSTATE 53100. Deleting rows does not necessarily return
allocated pages. Dropping an unneeded table or index releases its files.
Space used by uncommitted data, dead rows and pending cleanup can still
appear in the reading.

At 70% of the protected reserve the console warns the owner to reduce
writes. At 85% the broker revokes consumer login and terminates existing
consumer sessions, including open transactions. Management and recovery
access remain separate. Once use drops below 70%, the broker restores
consumer login. Gateway authorization, the current lease, binding and
external policy still apply. A pressure pause keeps the writer and its
hardware reservation active.

## Broker and node requirements

Follow [managed PostgreSQL](postgresql-provisioning.md) for credentials,
retention, admission and TLS. Use one exclusive, dedicated ext4 block
device with 4 KiB blocks, project quotas enabled and no nested mounts.
Allow half the measured filesystem overhead for the execution scratch
disk. The entire backing device must fit in the other half plus the
selected data size and protected bytes. Increase measured overhead when
formatting, metadata or staging require more capacity.

After initdb, have the trusted broker assign a distinct nonzero project
with project inheritance to `pgdata/base/5` on that device. Keep existing
system relations, the parent directories and `pg_wal` outside that project.
Set a kernel hard block quota that covers the selected size rounded up to
whole pages plus measured project overhead, including the control marker.
Leave at least the signed protected bytes outside the hard quota after
filesystem reservations. Do this before customer access. Keep the project
and limits on reattachment. The node checks the mount, backing device,
project inheritance and quota before boot and for signed running receipts.
It also checks retained relation file membership before boot and initial
free project capacity on a fresh start. Missing proof blocks confirmation.

SQL is restricted to the pinned cluster's `postgres` database and default
placement, including explicit `pg_default`. No other customer tablespace,
temporary tables or large object creation is allowed. The protected SQL
marker binds the volume and data limit. A retained cluster without this
marker and the storage guards needs a verified offline upgrade. Never
reinitialize it. Startup checks that event triggers are enabled, the
storage trigger covers the expected commands and existing customer tables
still have both write guards. If a check fails, keep the volume offline
until the configuration or missing guards have been repaired.
Statement and DDL checks count file segments and forks
once across transactions and reject excess growth. A failed statement
can leave allocated blocks behind. The filesystem quota independently
bounds physical allocation even during a statement or rollback.

Run `initializePostgres` in the scope of the private attachment. Once it
returns, signal readiness and run the returned monitoring effect inside
that same scope. Abort the attachment on exit or detach. Only the verified
management session stays open. The broker samples the owned mount and
deducts the customer files from total usage to estimate protected use.
It checks the current writer grant when saving readings. Samples expire
after five seconds. Missing or stale measurements close gateway access.

## Verification still required

Run the [disposable journeys](postgresql-provisioning.md#disposable-verification)
to exercise a real fill, explicit placement, an overlapping transaction,
rejected growth, a temporary sort limit, retained WAL across checkpoints,
forced disconnection, recovery and a running sibling. Loopback uses file
sizes for the isolated cluster and synthetic node receipts.

Repeat P07 and P09 on the approved host before enabling workloads. Verify
the broker layout, device and project enforcement, actual guest resources,
the last usable page, peak overhead, archive outages, crash recovery and
reattachment. Measure maximum growth during detection and suspension under
concurrent writes, temporary spills and retained WAL. Increase the protected
reservation if necessary. Neither periodic measurements nor the 256 MiB WAL
checkpoint target bound WAL growth. Keep durability enabled throughout.
