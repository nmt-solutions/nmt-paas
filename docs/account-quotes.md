# Account quotes in INR

## Approved acceptance boundaries for Story 56

- The signed-in Chromium journey opens Account → Billing in the disposable
  console. It checks the shipped restrictions, eligible profiles, quoted
  amounts, consent, expiry, and balances after reload. The temporary rate
  card and database clock cannot establish live merchant approval.
- Authenticated tRPC requests against that console exercise rejected inputs,
  stale selections and isolation across accounts. They cannot establish how
  clearly the terms are displayed.
- The account and quote services against migrated loopback PostgreSQL check
  concurrent changes, rounding, method limits and retained terms. They
  cannot establish provider capture, mandates or hardware readiness.

## Reviewing a quote

Open **Account → Billing** for the plan comparison and profile limits.
Hardware still needs [runtime evidence](service-hardware.md). One account
shares the allowance across its projects, including PostgreSQL.

The shipped [billing settings](../apps/web/src/config/billing.json) have
no rate card or merchant approval. There is no payment action. An owner
can review amounts only when the server has a versioned INR card with
integer paise prices for the three packs, monthly prices and distinct
provider plan IDs for both paid tiers, and a list of enabled methods
with their limits. A malformed card supplies no offers. A plan needs at
least one method that covers the full monthly amount, subject to the
catalog ceiling of ₹14,999. [Payment collection](account-payments.md)
also requires a verified merchant and mode binding in application settings.
Credentials cannot enable checkout.

**Review quote** saves the cost and terms without recording consent,
placing an order, changing the plan or granting compute. An immediate
plan payment covers the remainder of the current period. Future fixed
monthly renewal requires separate consent starting at the next UTC
boundary. An upgrade requires replacement authorization. A one-time
extension has no recurring charge. The real merchant, INR bindings and
payment verification remain separate launch requirements under P16 and
[ADR 0007](adr/0007-use-razorpay-with-nmt-owned-billing-periods.md).

## INR v1 calculations

The server samples PostgreSQL time at whole-second precision after
locking the signed-in owner's account. The current second counts.
Expiry is exclusive at the earlier of 900 seconds from issue or the
next UTC calendar month. The calendar month includes leap days.

- Multiply the difference in full monthly prices by remaining seconds
  and divide by actual seconds in that month. Round once to the nearest
  paise with ties up. In the synthetic leap February example, 1,252,800
  of 2,505,600 seconds remain. A 100,001 paise difference costs 50,001
  paise. Very late quotes may round to zero. No minimum charge or free
  upgrade is inferred.
- Apply the same fraction to the difference in full monthly CU-hours.
  Round down to a whole milli-CU-millisecond and add that increment to
  the actual included grant. This preserves earlier partial upgrades,
  usage and purchased debits. At the same midpoint, Free to Starter adds
  900 CU-hours. Included hours expire at the reset.
- The 100, 500 and 2,000 CU-hour packs use fixed one-time prices and the
  [extension policy](compute-extensions.md) in effect at quote time.
  The usable maximum assumes the current active CU cap continuously from
  issue, unchanged plan and sufficient hardware. Allow for each month's
  included balance, then earlier purchases that expire first or at the
  same time. Cap the result at the pack size. Delayed payment, idle
  capacity and other limits can reduce actual use. A quote does not
  reserve hardware.

## Persistence and verification

Apply migration `20261224163533_account_quotes` before serving the console.
`account.billing` accepts no input. It returns only the signed-in owner's
eligible selections and latest review. `account.createQuote` accepts only
an offer key. Both paths derive current terms under the same owner lock.
The key binds the owner, month, grant size, plan, catalog, pricing, approval
and selected terms. Changing those inputs invalidates the selection.
Consumption continues independently. Each receipt snapshots usage at issue.
The monthly grant must already exist. Only the ordinary Account read or
admission opens it. Retain quote rows with their original monthly grants.

Use Node 24 or newer, Chromium and the [loopback console](console-status-and-logs.md).
Build `@nmt/jobs`, `@repo/api-sdk`, `@repo/database` and `@repo/redis`.
Only the disposable console copy uses synthetic prices. With
`AUTH_TEST_DATABASE_URL` pointing to a disposable loopback PostgreSQL
database, run these commands in `apps/web`.

```sh
npx playwright test test/console/account-quotes.spec.ts test/console/billing.spec.ts test/console/account.spec.ts test/console/compute-extensions.spec.ts test/console/compute-reservations.spec.ts --workers=1 --output=.next/quote-results
node tests/run-auth-workflows.mjs tests/account-quotes.test.ts
```
