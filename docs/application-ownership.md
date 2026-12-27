# Application ownership

## Acceptance boundaries

- The [console browser harness](console-status-and-logs.md) is the primary
  check. Two synthetic owners use the rendered console to inspect their own
  apps, see denied access on mismatched links and confirm the other owner's
  saved state survives reload. It cannot prove transaction ordering.
- Console HTTP and tRPC requests cover management, deployment history,
  runtime logs, retirement and [service credentials](service-credentials.md)
  across account changes. They exercise the real session and response
  boundaries but cannot verify the presentation of a denial.
- Disposable PostgreSQL and worker adapters check ownership changes, pooled
  connections and delayed operations against persisted decisions and observable
  effects. Fixtures cannot verify hosted identity, real providers or workload
  isolation. P15 and public self-service admission remain closed.

## Current ownership

The console uses the signed-in WorkOS user ID. A project belongs to its
current owner. An active app must belong to that project and have the same
creator. A deployment must also have that owner and creator. A supplied
project or deployment ID must match the selected app. A missing or foreign
resource has the same unavailable state. Going back to Projects fetches a
fresh list. Console tabs on the same origin announce the current account ID
or sign-out with `BroadcastChannel`. A change reloads signed-in workspaces
to clear dialogs and caches. No session data is sent. Each server request
checks the session independently, including in browsers without this API.
An open app retirement report rechecks access while visible and hides the
previous outcome if the check fails.

Each read includes the owner in the query. No owner is installed on a
pooled database connection. Environment keys, build settings and domains
have their own ownership checks. Log lines can come from builders, so a
history page uses the deployment's ownership in the same query that reads
the lines. [Live subscriptions](console-status-and-logs.md) keep their
existing session and deployment checks. The credential's scope, generation
and lifetime must still match when recording last use.

Settings and retirement writes lock the app and project until commit.
Retirement excludes foreign children from visibility changes and host
cleanup. An unresolved child leaves project cleanup pending. An operator
can finish [recorded cleanup](deployment-retry-recovery.md) on a retired
resource only while its recorded ownership still matches.

## Delayed operations

Admission checks the app and repository when saving the deployment and
dispatch. A submission ID remains reserved even if access ends. Claim,
handoff, acknowledgement and result reads check ownership again. A stale
acknowledgement cannot confirm dispatch. Worker writes check the deployment,
app and project in the transaction recording the outcome. The worker passes
the admitted deployment and owner to builder logging. A container name
alone grants no access.

Apply the same checks to future services, results, volumes, backups and node
operations. Resolve each resource through its real parent and recheck current
authority before work and before recording results. Keep operator and service
client permissions separate from customer ownership.

Run `npm run test:console` from the root. For PostgreSQL coverage set
`AUTH_TEST_DATABASE_URL` and `IMPORT_TEST_DATABASE_URL` to disposable
loopback databases and run the web workspace's `test:auth`, `test:eligibility`,
`test:retirement` and `test:import` scripts. The worker fixtures need synthetic
`GITHUB_USER_NAME` and `GITHUB_PAT` values for standalone cleanup. No real
registry access is required.
