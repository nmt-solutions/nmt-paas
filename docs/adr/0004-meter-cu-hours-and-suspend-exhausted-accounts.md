# Meter allocated compute in CU-hours and suspend exhausted accounts

Aggregate each owner's allocated compute size over running time in
CU-hours, including idle running instances, while keeping storage and
network quotas separate so compute usage follows resource allocation.
Exhausting compute allowance gracefully stops service and database
compute and gives tasks a bounded cancellation window, preserving data
and accepted work while rejecting new task submissions without
acceptance. Essential account-management access remains available, and
restoring allowance permits eligible work to resume without clearing
independent compatibility holds or retry-safety requirements.

The user account owns one plan and one shared allowance. Project, app, and
registered job-service counts are unlimited on every tier; there are no
per-project grants or creation fees. Each instance reserves independently
selected hardware. Active compute, concurrency, storage, transfer, and creation
rates bound usage without an additional project/app count gate.

Included allowance resets monthly in UTC without carry-forward.
Purchased CU-hours also expire at the period boundary by default, with
carry-forward available through configuration. Absolute run deadlines
continue through suspension, and missed schedule occurrences do not
produce an automatic catch-up burst when allowance is restored.

Published profile versions bind resource allocations to CU weights,
using the larger of allocated vCPU and workload RAM divided by 4 GB.
The free FE/BE/task 0.5-vCPU / 256-MB profile remains 0.5 CU;
PostgreSQL uses the Neon-based 0.25-vCPU / 1-GB minimum at 0.25 CU.
Each resource independently selects its hardware while FE/BE/DB/builds/tasks
and hooks consume the same owner allowance across all projects. Reserve
platform/runtime and database system overhead separately from usable
workload limits, and use separate tier-configured build profiles.
Storage and network exhaustion restrict their corresponding activity
while preserving unrelated resources; each purchase keeps its recorded
expiration and carry-forward terms despite later configuration changes.

Allowance restoration automatically reconciles intended-running
resources in dependency order while preserving manual stops, terminal
states, and compatibility holds. Database deletion requires explicit
owner action or a published retention/inactivity policy with advance
warning; compute exhaustion alone starts no deletion countdown.

Paid tiers use monthly subscriptions for larger profiles and included
allowances, with one-time CU-hour extensions available separately.
Subscription entitlements and purchased extensions remain distinct.

Paid subscriptions use calendar-month UTC periods with immediate starts
and upgrades, prorated charges/additional included CU-hours, and
downgrades or cancellations effective next period. Preserve consumed
usage; pause instances that lose profile eligibility while retaining
their data for explicit resizing or renewal.

The [initial numeric catalog](../config/platform-defaults.v1.json) fixes
Free/Starter/Pro allowances at 200/2,000/8,000 shared CU-hours, with complete
resource and execution bounds in the [selected baseline](../platform-runtime-and-limits.md).
The [PG and Linux requirements](../platform-postgresql-and-linux.md) map Neon's
PG hardware sizes into these unified plans without a separate PG grant or bill.
[ADR 0007](./0007-use-razorpay-with-nmt-owned-billing-periods.md)
selects Razorpay collection and 48-hour renewal-only grace, with
provisional allowance reconciled against the same consumption ledger.
