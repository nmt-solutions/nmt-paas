# Renewal grace and settlement

## Approved acceptance boundaries for Story 59

- Drive Account and Projects in Chromium with a persistent disposable console.
  Check collection status, UTC dates, usage, eligibility and recovery after
  reload. PGlite serializes requests and cannot demonstrate row locking.
- Exercise the authenticated account API and signed payment inbox for owner
  isolation, cancellation and delayed or repeated evidence. These checks
  cannot establish that a debit succeeded.
- Race the payment and capacity workers with account reads on disposable
  PostgreSQL. Check monthly balances, settlement and deadline decisions.
  These checks cannot verify presentation or physical shutdown.
- Use loopback HTTP payment and signed workload fixtures to exercise retries,
  disputes, revocation, interruption and retained data. They cannot establish
  merchant approval, P16 or readiness of the separate Linux workload host.

## What the owner sees

At 00:00 UTC on 1 March a previously paid Starter owner with an authorized
renewal can use 2,000 provisional CU-hours. Account shows **Renewal pending**
until capture, loss of eligibility or 00:00 UTC on 3 March. First access on
2 March still leaves less than a day. A retry or a restart cannot move the
deadline. A separately authorized change from Pro to Starter allows only
Starter. Initial purchases, upgrades, extensions and returns to Free get no
grace of their own.

For a failed debit, [pending and halted have different meanings](https://razorpay.com/docs/payments/subscriptions/states).
Pending can be retried. A halt, cancellation, revocation, dispute or the
deadline ends provisional access. **Renewal grace ended** keeps recorded
usage. With 50 CU-hours used, Free has 150 left. With 250 used, Free has
zero left and no new debt. Valid extensions retain their own debits and
expiry. Incompatible or exhausted services pause under the existing
[recovery](compute-recovery.md) and [retention](postgresql-retention.md) rules.

**Renewal payment confirmed** means a verified payment settled the invoice
month. The same owner who used 250 CU-hours has 1,750 left on Starter, even
after fallback. An older invoice cannot renew a later month. Check the next
scheduled date under Billing before changing or cancelling the collector.

## Deployment and recovery

Drain older workers and apply `20261224195712_renewal_grace` before updating
the console and workers together. No historical authorization is a capture.
Keep checkout and public activation closed pending P16 and the separate Linux
workload evidence. The [catalog](platform-runtime-and-limits.md#renewal-grace-selected-for-v1)
defines the deadline and tier limits. Existing hardware, capacity and shared
compute checks still apply.

The account lock serializes grant changes, admission and settlement. Eligibility
requires the previous period's verified plan Order or retained capture, the
intended collector within its authorized cycles, and no conflicting evidence.
The existing monthly grant stores the provisional, fallback or settled state.
Neither a fallback nor an invoice replaces the usage ledger. The capacity
worker closes provisional grants even during cleanup without payment access.
Reads also check the UTC deadline directly.

The payment worker checks the saved mandate at the boundary and at most six
hours apart during normal collection. Signed [subscription deliveries](https://razorpay.com/docs/webhooks/subscriptions)
can bring a check forward. A missing delivery can be recovered from a
[paid invoice](https://razorpay.com/docs/api/payments/subscriptions/fetch-invoices)
with the matching billing start. Both paths enter the same
[charge reconciliation](account-renewal.md#duplicate-renewal-charges).
A callback, activation or reported payment count alone cannot settle a grant.
Check the owner, original Order, replacement chain, subscription, invoice,
refunds and signed events together when a payment needs review. Never create
a replacement collection or an extra charge to cover grace.
