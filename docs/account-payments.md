# Captured Orders and account allowance

The current release shows Free, Starter and Pro under **Account → Compare plans**.
Signups use Free. Checkout, extensions, plan changes, payment callbacks and
renewals are closed. The payment flows below are for isolated tests with
synthetic prices and a local provider.

## Approved acceptance boundaries for Story 57

- Chromium drives sign-in and Account → Billing against an isolated console.
  Check checkout, recovery, replay, failures and visible balances across
  reloads. The browser database cannot prove concurrent row locking.
- Authenticated account operations and the signed HTTP webhook exercise
  owner isolation, tampering and raw delivery. They cannot prove settlement.
- The payment and account services on migrated loopback PostgreSQL exercise
  concurrent submissions, interruption, expiry and exactly-once grants.
  They cannot verify presentation or provider behavior.
- A disposable loopback Razorpay adapter fixture exercises authenticated
  Order requests, callbacks, delayed or ambiguous responses and adverse
  events. It cannot establish merchant approval, real capture or P16.

## Owner workflow

Open **Account → Billing**, review the [INR quote](account-quotes.md) and
select **Checkout**. This pays only the immediate amount. A plan payment
buys the quoted current UTC period. It does not authorize future collection.
After capture owners can [authorize or replace monthly renewal separately](account-renewal.md).
An extension keeps the expiry and carry-forward policy accepted with its
Order. Amounts below Razorpay’s ₹1 minimum cannot start checkout.

Use **Check payment** after an interruption. **Resume checkout** reuses a
pending or failed Order. Wait for confirmation after authorization.
Recent payments lists up to nine earlier Orders alongside the latest status.
A payment marked for review should not be paid again.

## Activation remains closed

Apply migration `20261224171057_payment_orders` before the console upgrade.
Keep [billing settings](../apps/web/src/config/billing.json) closed until
P16 establishes the merchant, enabled methods, approved INR bindings, capture
settings, independently verified test-mode evidence and authorization to
collect. The shipped checkout is null. A reviewed checkout binding records
the merchant account ID, mode and verification decision. Credentials alone
never enable collection. The isolated test console supplies synthetic
settings and a loopback endpoint.

The server adapter uses `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and a
separate mode-specific `RAZORPAY_WEBHOOK_SECRET`. Only the public key ID
goes to Standard Checkout. The disposable test harness sets a local port
in its own copy of the billing settings. The host is fixed to loopback for
that fixture. Live mode rejects the port and uses the fixed Razorpay origin.
Use independent test and live credentials, webhook secrets and databases.
Keep these settings out of workload environments. No live merchant,
checkout, renewal mandate, refund or debit was exercised.

## Verification and recovery

- A signed-in owner submits only the latest quote ID. With the account
  locked, the server validates the current offer, period, price, merchant
  and mode, then commits a unique intent before [creating an Order](https://razorpay.com/docs/api/orders/create).
  The receipt is the quote UUID. The notes bind the owner and purchase
  without disclosing the account ID. A lost create response permits
  [lookup by receipt](https://razorpay.com/docs/api/orders/fetch-all) only.
  A missing receipt remains unknown until expiry. Conflicts go to review.
- The authenticated [Checkout handler](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps)
  posts to `/api/payments/checkout`. Verify its HMAC using the saved Order ID.
  The provider-only `POST /api/payments/webhook` verifies the
  [raw body](https://razorpay.com/docs/webhooks/validate-test) before decoding.
  Acknowledge supported events only after saving the delivery ID, digest and
  reconciliation fields. Conflicting reuse of an event ID fails. Keep
  signatures, raw bodies and payment instrument data out of storage and logs.
- The console startup worker claims due checks in short transactions.
  Authenticated Order and [payment reads](https://razorpay.com/docs/api/orders/fetch-payments)
  happen outside locks. Use automatic capture. Only a fully paid Order
  and one matching captured payment can settle. Payment creation time
  alone cannot establish when capture happened. If confirmation first
  arrives after the quote expires, hold the charge for review even if the
  payment started earlier. The worker can recover without a browser.
- The payment claim, owner lock, inbox completion and
  [allowance change](compute-extensions.md) share a transaction. The
  payment ID and Order ID are unique. A second capture on one Order,
  stale plan change, late payment or mismatched amount never adds compute.
  Keep the monthly consumption ledger, existing reservations and purchased
  debits. Normal [quota recovery](compute-recovery.md) still applies.
  The Order’s plan expires at the next UTC boundary. Without a verified
  renewal the account falls back to Free. Unbounded existing plans retain
  their prior behavior.
- Reconcile [refunds](https://razorpay.com/docs/webhooks/refunds) and
  [disputes](https://razorpay.com/docs/webhooks/disputes) against the saved
  payment and provider state. An adverse delivery blocks a new grant even
  when a successful read was already in flight. Preserve existing grants
  and consumption for financial review. Inspect the receipt, payment IDs,
  event history and grant time before deciding any adjustment. No automatic
  Order refund, clawback, new debit or renewal follows a review. The
  [duplicate renewal policy](account-renewal.md#duplicate-renewal-charges)
  applies only to verified subscription charges. A stale success
  cannot clear it. Retain Orders, inbox, quotes and allowance history together.

## Disposable verification

Use [the console harness](console-status-and-logs.md) and a disposable
loopback PostgreSQL database in `AUTH_TEST_DATABASE_URL`. Build
`@nmt/jobs`, `@repo/api-sdk`, `@repo/database` and `@repo/redis`.
Run these commands from `apps/web`. Chromium intercepts the Checkout
script locally. The fixture signs synthetic deliveries and serves the
authenticated HTTP contract only on loopback. Browser tracing, screenshots
and video are off.

```sh
npx playwright test test/console/payments.spec.ts test/console/account-quotes.spec.ts test/console/billing.spec.ts test/console/account.spec.ts test/console/compute-extensions.spec.ts test/console/compute-reservations.spec.ts --workers=1 --output=.next/payment-results
node tests/run-auth-workflows.mjs tests/payments.test.ts
node tests/run-auth-workflows.mjs tests/account-quotes.test.ts
node tests/run-auth-workflows.mjs tests/resource-starts.test.ts
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
```
