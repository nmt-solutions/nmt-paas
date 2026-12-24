# Account plan and monthly compute

## Acceptance boundaries

- The [console browser harness](console-status-and-logs.md) signs in through
  AuthKit, opens Account and checks the plan, shared usage and UTC reset on
  desktop and mobile. It revisits the account after project creation, reload
  and another sign-in. This cannot establish hosted WorkOS readiness.
- Authenticated HTTP requests exercise concurrent callbacks, retries, denied
  account selection and the existing project import workflow with synthetic
  providers. They cannot establish how the console presents the results.
- The migrated PostgreSQL persistence contract checks the number of accounts
  and monthly grants, exact integer usage, rollback and renewal. The local
  PGlite fixture serializes PostgreSQL transactions and cannot establish
  performance or locking behavior under production load.

## Reading an account

Open **Account** in the console to see the Free plan, usage across all
projects and the next reset at midnight UTC. The `account.plan` query
accepts no input. AuthKit supplies the WorkOS user ID. Email addresses,
project IDs and admin permissions grant no additional account access.

The AuthKit callback and account query use the same transaction. A primary
key on the owner identifies the account, and a second key on the owner
and UTC month identifies the included compute grant. A conflict preserves
the saved grant and usage. If persistence fails after authentication,
**Try again** repeats the transaction with the verified session. The
authorization code stays single-use.

The first sign-in or account read in a new UTC calendar month records that
month's allowance with zero usage. Prior periods stay intact. See
[purchased compute](compute-extensions.md) for extension expiry, upgrades
and settlement across a reset. Each Free
grant records [catalog 2026-11-07.3](config/platform-defaults.v1.json) and
720,000,000,000 milli-CU-milliseconds (200 CU-hours). Project and app
creation have no grant or usage side effects. See [Account compute
usage](compute-usage.md) for signed runtime measurements, earlier usage
and the current month's project and resource breakdown.

## Activation and verification

[Application configuration](../apps/web/src/config/activation.json) keeps
hosted WorkOS sign-in closed pending [P15](https://github.com/nmt-solutions/nmt-paas/issues/34)
and public workload admission closed through [Story 75](https://github.com/nmt-solutions/nmt-paas/issues/122).
Supplying keys cannot activate either capability.

Run `npm run test:console` from the repository root. The pending case
exercises the checked-in configuration. The other cases change only
temporary application copies and use the loopback WorkOS provider.
The project case uses a separate database, synthetic GitHub responses
inside the test process and a loopback queue acknowledgement. No build
or workload runs. The fixtures supply no evidence for real activation.

For simultaneous database access, run `npm run test:auth --workspace web`
with `AUTH_TEST_DATABASE_URL` pointing to a disposable local PostgreSQL
database. The suite migrates a temporary schema and checks two batches of
32 parallel account requests, before and after recording usage.
