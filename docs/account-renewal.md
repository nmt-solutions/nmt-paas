# Separate monthly renewal authorization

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
  verified renewal the existing Free fallback applies. Replacement handoff,
  grace and settlement of later periods are separate work.
- Buying a one-time extension neither starts nor replaces a renewal.

## Deployment and recovery

Apply migration `20261224180201_renewal_intents` before updating the console.
Keep the reviewed billing configuration closed. P16 still requires merchant
approval, enabled methods and limits, approved INR prices, provider plan IDs
and independent test-mode evidence. Only the disposable fixture sets
`rateCard.renewalCycles` to 12. The number of cycles belongs to the approved
rate card and is part of the reviewed quote. Missing terms never enable
renewal. Credentials and the payment worker follow the existing Order setup.

The server [fetches the plan](https://razorpay.com/docs/api/payments/subscriptions/fetch-a-plan)
and matches its monthly interval, currency and price before setup. Only
methods still eligible under the quote, approved limits and catalog ceiling
appear in Checkout. Under the owner lock, store one intent per owner and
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
