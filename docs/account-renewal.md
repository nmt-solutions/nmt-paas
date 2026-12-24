# Separate monthly renewal authorization

## Approved acceptance boundaries for Story 58, paid upgrades

- The signed-in Account journey in Chromium checks incremental checkout,
  profiles, remaining allowance and separate replacement consent after a
  reload. Its disposable database cannot exercise competing row locks.
- Authenticated account actions, Checkout and the signed event inbox check
  isolation, stale callbacks and replay. They cannot prove settlement.
- The account and recovery services on disposable loopback PostgreSQL check
  concurrent requests, preserved consumption, interrupted handoff and
  duplicate renewal reconciliation. They cannot verify presentation.
- The loopback HTTP adapter checks the identity and state of both mandates,
  cancellation, capture and refund evidence after lost replies. These
  synthetic contracts cannot establish eligibility or pass P16.

## Approved acceptance boundaries for Story 58, Free to paid

- The signed-in Chromium journey through Account and Billing checks the
  two consent steps, prices, UTC dates, retained usage, isolation and
  recovery after reload. The isolated console cannot prove row locking.
- Authenticated account operations, Checkout and signed webhook delivery
  check ownership, tampering and replay. They cannot establish settlement.
- The payment and renewal services on migrated loopback PostgreSQL check
  competing requests, interrupted delivery and durable recovery. They
  cannot verify presentation.
- The loopback HTTP adapter checks the plan, subscription terms, signatures
  and uncertain provider replies. Synthetic evidence cannot establish
  merchant eligibility, authorize collection or pass P16.

## Account and Billing

A Free owner reviews the [quote](account-quotes.md) and uses **Checkout**
for the remainder of this UTC month. Only a [verified captured Order](account-payments.md)
changes the current grant. At noon UTC on 15 February 2028, the fixture's
₹1,000.01 Starter plan costs ₹500.01 for the remaining half month. It adds
900 CU-hours. An owner who used 50 of the Free plan's 200 hours has 1,050
of 1,100 hours left.

**Authorize renewal** opens a separate confirmation for the full monthly
price, number of payments and next UTC boundary. In this example the first
scheduled renewal is 1 March at 00:00 UTC (05:30 IST). This date sets the
start of the subscription. It makes no promise about settlement time.

- **Authorization incomplete** leaves the purchased period and usage alone.
  **Resume authorization** opens the same pending subscription. **Check
  renewal** asks the server to verify it again after a lost reply.
- **Renewal authorized** records permission to collect. This step cannot
  grant a second allowance or extend the paid period.
- Cancellation or review keeps the current plan through its paid end date.
  Never create another collector to resolve an uncertain result. Without a
  verified renewal or [eligible grace](renewal-grace.md), Free applies
  at the UTC boundary.
- Buying a one-time extension neither starts nor replaces a renewal.

For next-period downgrades, cancellation, or recovery of services after a
paid period ends, see [Scheduled plan changes](scheduled-plan-changes.md).

## Paid upgrades

At the same February midpoint the synthetic Starter to Pro upgrade costs
₹1,500.01 now, half the ₹3,000.01 monthly difference rounded up to a paise.
The [captured Order](account-payments.md) adds 3,000 CU-hours to the existing
1,100. The owner who spent 50 has 4,050 left. Any earlier extension debits
stay on their original purchase. Pro profiles apply immediately, subject
to the existing host evidence and capacity checks.

The old renewal may still collect until the owner selects **Replace
renewal**. This action stops the previous subscription first. A separate
Checkout asks for permission to renew Pro at ₹4,000.02 per month from
1 March at 00:00 UTC. Leaving this step incomplete can leave no renewal.
With no prior mandate the action is **Authorize Pro renewal**. This flow
applies to both [domestic cards](https://razorpay.com/docs/payments/subscriptions/update)
and [UPI AutoPay](https://razorpay.com/docs/payments/subscriptions/faqs).

Use **Check renewal** after an interruption. Once cancellation is confirmed,
**Resume authorization** reopens only the saved replacement. If the two
records disagree, stop for review. Check the owner, UTC boundary, both
receipts, provider subscription states and signed deliveries before taking
any action. A cancelled, abandoned or failed authorization never changes
the paid current period.

## Deployment and recovery

Apply migrations through `20261224195712_renewal_grace` before updating the console.
Keep the reviewed billing configuration closed. P16 still requires merchant
approval, enabled methods and limits, approved INR prices, provider plan IDs
and independent test-mode evidence. Only the disposable fixture sets
`rateCard.renewalCycles` to 12. The number of cycles belongs to the approved
rate card and is part of the reviewed quote. Missing terms never enable
renewal. Credentials and the payment worker follow the existing Order setup.

The server [fetches the plan](https://razorpay.com/docs/api/payments/subscriptions/fetch-a-plan)
and matches its monthly interval, currency and price before setup. Only
methods still eligible under the quote, approved limits and catalog ceiling
appear in Checkout. Under the owner lock, store one intended collector per owner and
next UTC month before the only [subscription create](https://razorpay.com/docs/api/payments/subscriptions/create-subscription).
Set quantity one, the quoted cycle count and the same boundary for start and
authorization expiry. No add-ons or advance bill are requested.

Reconcile lost creates by [listing subscriptions](https://razorpay.com/docs/api/payments/subscriptions/fetch-subscriptions)
for the plan in the five-minute creation window. Require one matching
opaque owner and Order binding. A missing match stays unknown. Conflicts
or a scan reaching 1,000 results require review. Never repeat the create.
The startup worker claims due checks and retries reads after interruption.

The existing [Checkout callback](https://razorpay.com/docs/payments/subscriptions/integration-guide)
verifies the payment ID followed by the saved subscription ID. Raw signed
webhooks share the payment inbox. A new delivery invalidates older reads.
Only [fresh subscription evidence](https://razorpay.com/docs/api/payments/subscriptions/fetch-subscription-id)
with matching terms, identity and an eligible payment method confirms
authorization. A cancellation cannot be undone by delayed success.

The handoff transaction links the original intent to its successor and
reserves that successor in the same unique owner and month slot. The
original binding remains available for late events. While replacing,
resolve any missing old ID by lookup. Record the cancellation request before
[cancelling immediately](https://razorpay.com/docs/api/payments/subscriptions/cancel-subscription).
After an interrupted send, read the old state again. Space cancellation
attempts by at least 30 seconds. Only confirmed cancellation or expiry
allows the transition to a new create. Record that transition before the
request. An unknown create allows lookup only. Recheck both subscriptions
before resuming or confirming authorization. Setup closes at the UTC
boundary.

## Duplicate renewal charges

The signed [subscription.charged](https://razorpay.com/docs/webhooks/subscriptions)
delivery saves a payment identity alongside the existing inbox transaction.
This work survives UTC rollover. Recovery verifies the saved subscription
binding, [payment](https://razorpay.com/docs/api/payments/fetch-with-id),
[paid invoice and billing start](https://razorpay.com/docs/api/payments/subscriptions/fetch-invoices),
amount, currency and [existing refunds](https://razorpay.com/docs/api/refunds).
Under the owner lock, keep one verified capture for the intended collector
and month. That payment [settles the monthly grant](renewal-grace.md).
A retired collector's charge waits for that evidence and adds no compute.

For a verified duplicate, persist the refund decision and reuse its UUID
as the receipt and idempotency header for the same
[normal refund](https://razorpay.com/docs/api/refunds/create-normal).
Read provider state before any retry. An accepted refund stays pending
until the refund is processed and the payment shows a full refund.
An earlier [refund event](https://razorpay.com/docs/webhooks/refunds)
also blocks another request. Conflicting evidence, partial or failed
refunds and disputes require financial review. Check both subscriptions,
invoices, payment and refund IDs and the inbox together. Account shows
pending, reviewed and refunded charges after reload.

## Local verification

Use the [isolated console](console-status-and-logs.md) with synthetic
prices, intercepted Checkout, local credentials and a loopback provider.
Build `@nmt/jobs`, `@repo/api-sdk`, `@repo/database` and `@repo/redis`.
From `apps/web` with a disposable loopback PostgreSQL database in
`AUTH_TEST_DATABASE_URL` run

```sh
npx playwright test test/console/renewals.spec.ts test/console/payments.spec.ts test/console/billing.spec.ts test/console/account-quotes.spec.ts --workers=1 --output=.next/renewal-results
node tests/run-auth-workflows.mjs tests/payments.test.ts
node tests/run-auth-workflows.mjs tests/account-quotes.test.ts
```
