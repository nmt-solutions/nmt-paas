# Scheduled plan changes

## Approved acceptance boundaries for Story 58

- Chromium drives Account and Projects through a UTC reset. Check current
  rights, dated changes, repeat requests, retained data and explicit recovery
  after reload. The browser database cannot prove concurrent row locking.
- Authenticated account actions and signed callbacks exercise owner isolation,
  stale consent and replay. They cannot establish provider settlement.
- The account, payment and capacity workers on disposable PostgreSQL check
  competing writes, interrupted requests and usage across the boundary.
  They cannot verify presentation or physical termination.
- The loopback subscription adapter and signed execution fixtures check
  the actual collector, guest stops and recovery. These synthetic contracts
  cannot establish merchant approval, P16 or Linux workload readiness.

## Owner workflow

In Account, open Billing and select **Change next plan**. Pro owners can
schedule Starter. Paid owners can cancel renewal and return to Free. Both
changes apply at the first instant of the following UTC month. Account keeps
the current plan, consumed compute and existing extensions until their
original limits apply. The schedule itself never credits or refunds usage.

Scheduling Starter stops the old renewal. The owner then chooses
**Authorize Starter renewal** and completes a separate Checkout for the
displayed monthly amount, start date and maximum number of payments.
An abandoned authorization cannot start another enrollment. The current
period is already paid. At reset an eligible [renewal in grace](renewal-grace.md)
can use Starter while collection is pending. A return to Free or an incomplete
authorization gets no grace. A verified capture confirms the same allowance.

## Cancellation and recovery

Apply the scheduled plan changes migration before deploying the console and
payment worker together. Drain older workers first. The migration backfills
the intent ID from the original quote so provider references remain valid.
Later intents have their own IDs and keep the original paid Order. A deferred
foreign key allows one transaction to retire the old row and insert its
successor under the unique owner and UTC start date constraint.

The server checks the owner, paid period, intended renewal and displayed
terms under the account lock. A paid upgrade may still have a Starter
collector. Use its saved merchant, mode, identity, plan and terms. A repeated
choice reuses the same intent. An older choice cannot replace a newer one.

Use [immediate cancellation](https://razorpay.com/docs/api/payments/subscriptions/cancel-subscription)
of the future collector and a fresh provider read before offering another
[subscription](https://razorpay.com/docs/api/payments/subscriptions/create-subscription).
This also works with methods that restrict
[subscription updates](https://razorpay.com/docs/payments/subscriptions/update).
A lost cancellation response leaves a durable check due. The payment worker
continues after midnight, including when an active subscription has already
collected. A lost create allows lookup only. Check Account for the last
requested change and any separate charges. Conflicting identities need
review. Never assume that a cancellation reverses an existing payment.
See [renewal reconciliation](account-renewal.md#duplicate-renewal-charges).

## Workloads

The capacity worker checks expired grants and incompatible sizes even when
admission is closed. It rechecks the owner and exact execution before stopping
a guest. Existing fencing, signed cleanup, metering and retention apply.
Missing proof keeps the disk reserved. No change rewrites a volume, releases
a manual stop or silently selects another profile.

In Projects, choose a verified size in Hardware with the same retained disk,
then explicitly start the app or database. The original image must fit the
new limits. Dependency, storage, quota and host checks still apply. If no
choice fits the disk, recovery needs a plan and verified hardware that do.

## Isolated verification

Follow [local billing verification](account-renewal.md#local-verification).
The database browser fixture also needs PostgreSQL 18.6 and OpenSSL on
the local process path. From `apps/web`, with only disposable loopback
fixtures configured, run

```sh
npx playwright test test/console/plan-eligibility.spec.ts test/postgres/plan-eligibility.spec.ts test/console/app-resizing.spec.ts test/postgres/resizing.spec.ts test/console/compute-suspension.spec.ts --workers=1 --output=.next/plan-results
node tests/run-auth-workflows.mjs tests/resource-starts.test.ts
```

P16, actual payment methods, prices and separate Linux host validation
remain prerequisites for activation. These tests leave public admission
and production checkout closed.
