# UTC resets and purchased compute

## Approved acceptance boundaries for Story 55

- Chromium drives the signed-in Account and Projects views against the
  disposable console. Check mixed balances, UTC rollover, purchase terms,
  upgrades and observable guest effects across reloads. PGlite serializes
  transactions and cannot prove concurrent locking.
- The server entitlement and account interfaces on loopback PostgreSQL
  exercise duplicate delivery, invalid terms, isolation and settings changes.
  Synthetic entitlements cannot establish payment verification.
- Worker admission, recovery and signed execution reports on PostgreSQL
  exercise concurrent reservations, lost replies and late settlement.
  These fixtures cannot prove physical isolation or public readiness.

## Reading the balance

Open **Account** for this month's usage, available compute and the next
reset. **Purchased compute** lists each extension's remaining CU-hours,
exclusive expiry at midnight UTC and original carry-forward terms. A
reservation reduces availability without spending any of those hours.
Expired purchases stay visible with zero available.

The PostgreSQL clock determines the calendar month after the owner lock.
Each month has its own included grant. The first read or admission opens
it without copying any unused included compute. An extension stays in one
row for its entire lifetime. In [application settings](../apps/web/src/config/compute-extensions.json),
`carryForwardMonths` counts extra UTC calendar months beyond the purchase
month. Zero is the catalog default. For example, a February purchase with
one extra month expires on April 1 at 00:00 UTC. A later change applies
only to new purchases.

## Server contract

Deploy migration `20261224160848_compute_extensions` before updating the
console and workers together. Preserve the monthly grants, extensions,
usage rows and outstanding executions together during recovery. Existing
grants keep their totals, with zero usage attributed to purchases.

The [server entitlement adapter](../apps/web/src/services/compute-purchases.ts)
accepts an already verified owner, UTC month and unique purchase UUID for a
100, 500 or 2,000 CU-hour extension. A matching replay preserves the stored
terms even after reset. A conflicting owner, month or quantity fails. An
upgrade supplies the new plan and the verified **total** included
milli-CU-milliseconds for this month. Applying that total twice is safe.
The adapter updates the existing account plan and grant in one transaction.
It exposes no direct customer mutation. [Captured Orders](account-payments.md)
use the same ledger writes inside the payment transaction. Current-period
plan purchases expire at the next UTC boundary. An Order alone never
authorizes renewal. The shipped checkout remains closed.

For each positive increase in [signed running time](compute-usage.md),
spend remaining included compute, then extensions in expiry order.
Subtract the part already paid from extensions when calculating used
included compute. An upgrade leaves both total usage and extension debits
intact. Repeated reports add nothing. Only a return from zero unspent
compute marks a restoration for [schedules](task-schedules.md) and
[recovery](compute-recovery.md).

Issued [leases](compute-reservations.md) stop within their original month.
Pending cleanup can outlive it. Under the account lock, allocate older
unconfirmed intervals in month order against their own included compute
and eligible extensions. Only commitments on purchases still valid this
month reduce this month's available balance. A late stop settles against
the original month, even if a purchase has since expired. Unissued starts
must still fit the new month before receiving authority.

## Reproduce locally

Use the [console harness](console-status-and-logs.md) and an isolated
loopback PostgreSQL database in `AUTH_TEST_DATABASE_URL`. Build the workspace
packages including `@nmt/jobs`, `@repo/api-sdk` and `@repo/database`. From
`apps/web` run

```sh
npx playwright test test/console/compute-extensions.spec.ts test/console/account.spec.ts test/console/compute-reservations.spec.ts test/console/compute-suspension.spec.ts --workers=1 --output=.next/grant-results
node tests/run-auth-workflows.mjs tests/resource-starts.test.ts
node tests/run-auth-workflows.mjs tests/task-schedules.test.ts
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
node tests/run-auth-workflows.mjs tests/auth-workflows.test.ts
```
