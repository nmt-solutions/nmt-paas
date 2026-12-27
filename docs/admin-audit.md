# Administrator audit and operational health

## Approved acceptance boundaries

- Chromium drives the isolated console from sign-in through real operations,
  Admin, filtering, reload, account changes and incident handling. It checks
  visible outcomes and resource effects at phone width. It cannot establish
  transaction ordering or hosted identity.
- Authenticated management requests check administrator and current resource
  authority, including stale pages, rejected filters and redacted results.
  They cannot establish browser usability.
- Disposable PostgreSQL exercises concurrent writes, retries, rollback,
  retention and bounded cleanup. Independent loopback peers supply failure
  outcomes. These checks cannot establish live delivery, payment, host
  isolation or activation.

## Use Admin

Sign in with the administrator permission and MFA. **Operational health**
shows outstanding incidents in your account or assigned infrastructure.
Each area shows one reference at a time. Refresh after handling an incident.
If the summary, node list or recovery check goes 10 seconds without an
update, Admin withholds the all-clear. Use **Check again** to request
fresh results even while a previous refresh is stuck.

**Audit history** lists ten events per page. Filter by event type and by
the last 24 hours, 7 days, 30 days or 365 days. Both choices survive reload.
**Event details** gives the production project and stable record or resource
references where available.

- **Runtime** opens Execution recovery. Verify the issuing node, execution
  and generation. A lost response keeps hardware reserved. Reconcile the
  existing stop with recent verification before relying on a release.
- **Node in quarantine** and **Node needs a check** link to the affected
  workload node. A verified stop cannot clear a restore quarantine. Match
  the inventory and follow the [incident and maintenance procedures](operational-readiness.md)
  before relying on a new preflight.
- **Compute** uses the current UTC grant and unspent extensions. Check
  Account for the reset or restoration. Preserve compatibility holds.
- **Provisioning** opens Machine provisioning. Check identity, preflight,
  existing allocation and cleanup. Keep uncertain commitments. A cleaned
  identity can still hold a slot. Never infer sanitization from a controller
  response. P18 remains failed and its disk stays quarantined.
- **Backups** opens Projects. Check the affected database's Hardware,
  archive access, space and recovery window. Verify an independent replacement
  before removing any recovery point.
- **Notifications** opens Account. Match the notice ID with independently
  verified delivery evidence. Follow [notification recovery](owner-notifications.md)
  for unknown sends and bounces. Avoid duplicate mail.

## Deployment

Apply `20261225055849_security_audit` before deploying the database package,
console and coordinators together. Stop older writers during cutover. Keep
migration and table ownership separate from the application role. Deny
TRUNCATE, schema changes and trigger administration to application processes.
Allow insert and scoped reads of security history and expiry deletion by
the trusted maintenance process. Restrict backups and database access as
for the original access receipts.

The migration copies only unexpired, recognized secret access receipts.
Older receipts identify the account but may lack an actor role. Those
entries show **Unspecified** unless the receipt identifies a build worker.
Sign-in and administrator verification require a recorded event before
issuing a cookie. Logout always clears local cookies, even when recording
the remote revocation result fails. That failure emits a generic warning.

Security history survives project disposal. A principal can inspect only
their current account and assigned resources. Lost ownership, retirement
or a changed production relationship hides the affected entries. Replaying
a page cursor applies the same checks as a new query. Event IDs are random,
and there are no global sequence numbers or totals. Operator actions on
a guest reference the issuing infrastructure and execution. They confer
no customer project access.

The console excludes entries at 365 elapsed days using PostgreSQL time.
Its startup worker removes at most 250 expired ledger entries and 250
expired secret receipts per pass. Multiple processes skip locked rows.
Backlogs drain on short intervals. A cleanup outage delays deletion but
does not extend search visibility. Keep runtime logs on their separate
plan retention schedule.

Use only a disposable loopback `AUTH_TEST_DATABASE_URL` with the
[console harness](console-status-and-logs.md). The local checks grant no
provider, payment, workload or host approval.
