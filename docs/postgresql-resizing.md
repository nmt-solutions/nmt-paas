# PostgreSQL resizing

## Approved acceptance boundaries

- The primary Projects browser journey checks the saved policy, displayed
  size, failed changes, usage, reconnection and an unaffected sibling after
  reload. It cannot establish real hardware limits.
- The catalog policy checks plan ceilings, the fixed ladder and continuous
  eligibility throughout an autoscaling range. It cannot prove free capacity.
- The authenticated service API and persistence workflows check stale and
  overlapping requests, ownership, reservations, accounting and recovery.
  They cannot prove the physical writer stopped.
- The signed node adapter and disposable PostgreSQL 18.6 broker exercise
  writer handoff, real SQL load and retained rows on loopback. They cannot
  establish guest isolation, mount fencing or production readiness.

Public activation stays closed pending #67 and its prerequisites on the
separate approved Linux host.

## Owner workflow

Open **Projects**, then **Hardware** beside a running database. Open its
current compute setting. Choose a fixed size or check **Autoscale**, choose
the minimum and maximum and select **Apply size**. The service stays at
its current size if it already falls within the requested range. Otherwise
it moves to the nearest endpoint. Data capacity stays fixed.

Each CU allocates one vCPU and 4 GB of workload memory. The fixed ladder
starts at 0.25 and 0.5 CU, continues by whole units through 16 and then by
even units through 56. Free ends at 2, Starter at 16 and Pro at 56. Fixed
sizes above 16 stay on and retain the prior idle preference for a later
smaller size. Autoscaling stops at 16 CU and spans at most 8 CU. Every
step needs matching evidence on the same host for the retained volume.

A size change restarts PostgreSQL. Clients must reconnect to the same
private address with their existing credentials. An interruption can abort
open transactions. The replacement starts with external access off.
Check **External access** before reconnecting external clients.

## Load and handoff

The private broker samples authenticated customer activity alongside
the storage check. A five-second window with at least eight samples and
at least 80% showing one runnable customer statement per allocated CU
requests one step up. Waiting statements and management probes do not
supply demand. A quiet minute with no customer activity or open transactions
requests one step down. Short queries that finish between samples reset
that minute, including on pooled connections. Scaling requires fresh
observations, the current sizing revision and the same healthy writer.
The coordinator checks requests
independently of lease renewal. An unavailable size leaves the writer
in place. A later observation can request it again.

Before issuing a stop, lock ownership, plan, service, request, node and
grant. Check the full range against current account and physical limits.
Hold the larger allocation in each dimension for the handoff. Cover the
existing lease, the next 300-second lease and competing holds from the
same owner allowance. The pending resize and reservation live on the
original execution. Gateway authorization ends with the stop claim.

Only a signed stop with the expected identity, retained volume and running
duration can advance the operation. In the same transaction, settle the
old size at its original rate and grant and claim a fresh execution.
Dispatch after commit. A failed admission at this point keeps the confirmed
detach and usage. A replacement must pass the storage, credential, TLS and
SQL checks and supply a signed ready observation before updating the saved
size. Stopped time and unissued capacity add no usage.

**Recovery required** holds capacity until the exact guest can be checked.
Use **Inspect** after a lost reply. **Stop database** withdraws a pending
replacement. Retirement, manual and operator stops, quota exhaustion and
storage pressure cannot trigger automatic resizing. A failed start keeps
the prior saved size. After confirmed cleanup, use **Request start** and
**Start database** to reopen the retained cluster.

## Verification

Run the [PostgreSQL browser journeys](postgresql-provisioning.md#disposable-verification),
the catalog tests and the [capacity tests](resource-starts.md) on disposable
loopback databases. Test profiles and signed node replies are synthetic.
Repeat the complete offered ladder, storage, detach, load and resource
enforcement checks on the approved Linux host before activation.
