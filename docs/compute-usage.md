# Account compute usage

## Approved acceptance boundaries for Story 51

- Chromium drives the signed-in console against a disposable database and
  synthetic workers. Compare a mixed timeline with the shared Account total,
  project and resource details, including prior usage, reload and a narrow
  screen. This cannot prove physical runtime limits.
- The account and execution APIs against loopback PostgreSQL exercise
  concurrent delivery, lost replies, ownership, retirement and UTC grants.
  Check persisted balances and resource effects. These checks cannot verify
  how the console presents the results.
- Signed node reports and the disposable native sandbox contract exercise
  cumulative runtime, repeated cleanup, failures and lease bounds. Only the
  separately approved Linux host can verify real guest lifetimes.

## Reading Account

**Account** shows one monthly allowance for the signed-in owner. Expand a
project in **Usage by project** to see each service's runtime, builds, tasks
and customer hooks separately. **Exact units** shows the integers behind
rounded CU-hours. One CU-hour is 3,600,000,000 milli-CU-milliseconds.
The page refreshes every 15 seconds while visible. An unreachable node may
leave usage at its last confirmed value until recovery.

The previous grant balance stays intact. **Earlier usage** covers the
portion recorded before detailed attribution was available. No migration
assigns that amount to a project or replays old cleanup receipts.
Retirement leaves charges in place. If the project or service relationship
is gone, the owner still sees the charge without the new owner's names.

## Recording compute

Deploy the `20261224132306_execution_usage` migration, database package, SDK,
console workers and native manager together. Drain previous executions
before changing the receipt contract. Old build guests lack timing evidence.
Keep uncertain hardware held until verified cleanup.

The node journals the first running instant and the end of compute for
each execution. It signs cumulative integer milliseconds on start,
heartbeat, renewal, inspection and cleanup. Time starts at successful guest
start, including readiness checks and idle time. A failed build still costs
its running time. Image publication and routing grant no additional compute.
The manager caps usage at its local lease and hard deadline, including
when a renewal never arrives. A reservation, diagnostic, maintenance job,
released wait or stopped resource adds no time.

The coordinator rechecks the signed command against the locked reservation.
Within one transaction it updates the execution, its `ExecutionUsage` row
and the original monthly grant. Only the increase since the previous
verified duration counts. Each millisecond costs the larger of the guest's
millicores and its allocated bytes divided by 4,000,000. The remaining
reservation excludes time already charged. Repeated observations add
nothing. A shorter duration cannot release the hold. Restore the grant,
usage rows and executions together. If the execution records more charged
time than its usage row, settlement stays pending to avoid a double charge.

Admission already bounds each execution to one UTC month. A delayed final
reply settles against the month of issue even after a reset. A restart,
resize, retry, checkpoint resume or replacement has a fresh identity and its
own rate. Both guests consume compute during an overlap. Only a signed
terminal receipt releases the reservation. See [Shared compute reservations](compute-reservations.md)
for the available balance and shutdown timing.

## Disposable verification

Use the [console setup](console-status-and-logs.md) and the
[task worker setup](task-execution.md#disposable-verification). Build the
workspace packages first. From `apps/web` run

```sh
npx playwright test test/console/compute-usage.spec.ts test/console/production-replacement.spec.ts test/console/app-resizing.spec.ts test/console/service-retirement.spec.ts test/console/task-checkpoints.spec.ts test/console/task-hooks.spec.ts --workers=1 --output=.next/usage-results
node tests/run-auth-workflows.mjs tests/resource-starts.test.ts
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
```

The mixed journey starts with 12.5 CU-hours. Two 1 CU builds run for
3,600 ms each. A 0.5 CU frontend runs for 21,600 ms. A 0.5 CU task and its
0.5 CU failure hook run for 7,200 and 14,401 ms. The saved total must be
45,028,800,500 units, including the last half-CU millisecond.

Run the SDK tests with `npm run test:node --workspace @repo/api-sdk`.
Run `go test ./...` in `apps/node-manager` on a compatible Linux amd64
builder. These local contracts provide no public activation evidence.
