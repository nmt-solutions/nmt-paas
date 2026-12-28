# Service hardware and shared limits

## Approved acceptance boundaries

- The [console browser journey](console-status-and-logs.md) is primary. An
  owner chooses hardware for individual production services, changes one,
  reloads, and checks the other choices, stopped state, errors and shared
  account limits after deletion. This verifies the customer experience but
  cannot prove concurrent database behavior.
- Authenticated tRPC and disposable PostgreSQL exercise owner and lifecycle
  checks, same-owner races, creation across projects and imports, rollback,
  retained choices and unchanged grants. They cannot verify the layout.
- The catalog and runtime evidence boundary checks exact units, entitlements
  and unavailable configurations. Test evidence belongs only in disposable
  copies. Fixtures cannot establish real host capacity, P15 readiness or
  public workload admission.

## Selecting hardware

In **Projects**, open **Hardware** beside a service. The console shows
the saved production choice, if any. Choose CPU and memory together, then
choose persistent data for an app or database, or temporary storage for a
job. If the new size cannot use your current storage choice, select a
different capacity before saving. Select **Task** or **Customer hook** to
set independent defaults for the job service. Save and reopen Hardware to
check the result. A change
does not start a workload, change its source, create a deployment or alter
a compute grant.
Existing GitHub imports remain unclassified.

The server looks up the current owner, active project and matching service.
It checks the same scope under the project lifecycle lock when saving.
The server derives all allocations from the catalog. Clients send only the
target, version, profile ID and exact number of storage bytes. A changed
entitlement or withdrawn profile blocks a stale save. Previously saved data
remains intact.

## Account limits

The account row serializes changes across projects. A persistent choice
counts the full selected capacity on active projects, including stopped
services. Resizing replaces the previous capacity in the total. Retiring an
unused project releases its saved capacity. This does not delete data or
release any retained physical volumes. Task scratch, active compute
and outbound transfer are separate. Saving a stopped definition consumes
none of them. [Resource starts](resource-starts.md) reserve capacity before
execution. Running usage belongs to the metering story.

All three plans have unlimited project, long-lived instance and job service
counts. The rolling hour includes each service added at project creation
or later and each first GitHub import, even after retirement. Empty
projects, deployment retries and changes to existing settings consume no
creation slots. Exceeding the limit rolls back the entire request.

New accounts start on Free. The current persisted plan supplies limits
and the terms for a new UTC month. Existing grants retain their recorded
version, allowance and usage. No plan purchase or change is exposed here.

## Catalog and evidence

The server pins the full parsed [catalog](config/platform-defaults.v1.json)
at 2026-11-07.3, including the 2026-12-27.1 host baseline. The SHA-256
digest covers `JSON.stringify` output in published key order. A change
requires review and a new pin. Decimal MB and GB are used throughout.
One CU-hour is 3,600,000,000 milli-CU-milliseconds.

[Runtime evidence](../apps/web/src/config/hardware-evidence.json) ships
empty. With release admission enabled, an empty fleet offers the plan's
sizes for saved requests. **We’re at capacity** means the request can wait
for a worker. The catalog alone cannot allocate a machine, issue a grant
or start a guest. Malformed and conflicting reports do not count as an
empty fleet.
An evidence file must match `catalogVersion` and the full `runtime` object.
In `profiles`, each entry records `workload`, `profileId`, `cpuMillicores`,
`memoryBytes`, `storageBytes`, a `report` reference, `status` and the list of
`passed` checks. A size can qualify independently on several hosts. Each
host needs a single matching entry with status `VALIDATED`. Conflicting
reports for that host cannot be combined. See [private node placement](private-node-placement.md).
Use frontend, backend, database, task-attempt or customer-hook-attempt
as the workload. PostgreSQL uses `pg-` followed by the fixed CU size.
P02 and P03 apply to all sizes. Persistent storage also requires P07.
PostgreSQL additionally requires P08 and P09. A missing, ambiguous or
mismatched record makes the affected choice unavailable.

Run `npm run test:console` and `npm run test:catalog --workspace web`.
Use disposable loopback PostgreSQL for `npm run test:auth --workspace web`
and `npm run test:import --workspace web` as described in
[project services](project-services.md).
