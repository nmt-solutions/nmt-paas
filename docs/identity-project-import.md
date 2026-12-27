# Identity, projects and repository import

## Approved acceptance boundaries

- Chromium drives the isolated console through sign-in, verification, sign-out,
  account changes, project creation, source settings and first import. Reloads
  show what the owner can see and do. They cannot prove lock ordering.
- Authenticated HTTP and tRPC exercise callback state, authorization, redacted
  failures and safe retry. They cannot establish presentation or provider readiness.
- Disposable PostgreSQL tests exercise ownership changes, simultaneous writers,
  rollback, grants and durable submission identities. Loopback provider and queue
  fixtures show handoff, cancellation and recovery. They cannot establish hosted
  identity, workload isolation or public activation.

## Story 72, first batch

| Entry                                                  | Scope                                                                                    | Other callers                                                                                                                                                                |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth login, callback, step-up, logout and tRPC context | WorkOS, session and verification seals, current authority, audit, account initialization | Server components and credential, Jobs, payment and log routes use the session adapter. Log and Jobs streams recheck sessions. Notice delivery still uses the WorkOS client. |
| GitHub connection, Git and framework queries           | Owner-bound OAuth, installation, repository selection and framework detection            | The signed push endpoint belongs to automatic releases.                                                                                                                      |
| Projects                                               | List, create, add services and save production source                                    | Release and push handlers use the source resolver. Lifecycle, hardware, secrets and task operations share the project lock.                                                  |
| Deployment submission                                  | Replay, repository eligibility, first import and dispatch of the accepted identity       | App redeploy uses the existing-app path. Runtime management, retirement and background recovery have separate migration batches.                                             |

Keep the console origin and activation policy in the proxy. Keep deterministic
domain selection and browser code independent of server execution. The shared
database pool checks the control-plane fence on checkout. Do not cache a
connection or cookie password across requests.

## Request and transaction boundaries

- Each identity request scopes WorkOS calls to an abort signal. The SDK can
  reuse its signing key cache. Session checks still verify the signed user and
  session, administrator MFA, current provider status and expiry. Both seals
  depend on the current control-plane epoch. Logout clears both local cookies
  even when remote revocation cannot be confirmed.
- GitHub OAuth checks the pending owner's expiring state before provider I/O
  and consumes it once after checking the authorized installation and app.
  The scoped client restricts pagination and token exchange to the expected
  origins. Repository and framework selection use that installation's list.
- Source edits and deployment requests read GitHub before entering the write
  transaction. The transaction locks the owner's current installation and
  rechecks eligibility. First import keeps project, app, generated domain,
  encrypted environment, deployment and dispatch intent together.
- Replay uses the existing owner, submission ID and request fingerprint before
  resolving a new commit. The dispatcher runs after commit and releases its
  lifecycle lock even on disconnect. An uncertain handoff keeps its durable
  identity. The scheduler and worker still own asynchronous recovery.

The session and stream adapters are `consoleSession` and `checkSession`.
Source settings and release coordinators use `readSource`. The
[deployment and retirement migration](deployment-management.md) covers
`app.redeploy` and dispatch recovery. New admissions require the current
installation. A matching committed submission still replays without a new
installation check. See the [final caller inventory](server-workflows.md).

## Local verification

Use only disposable loopback PostgreSQL and Redis, generated credentials and
the test suites' synthetic peers. Build the workspace packages first. Set
`AUTH_TEST_DATABASE_URL` and `IMPORT_TEST_DATABASE_URL` to the empty local
cluster. Each workflow suite creates and drops its own schemas. Keep the
dispatch run separate from other checks.

From `apps/web` run the console specs with one Playwright worker. Include
`account-project`, `account`, `deployment-operation`, `ownership`,
`project-services`, `session`, `admin-audit`, `control-recovery` and
`service-credentials`. The recovery fixture uses its own local database and
queue. The other console journeys use the isolated browser harness.

From the root, run each of `npm run test:auth --workspace web`,
`npm run test:import --workspace web`, `npm run test:eligibility --workspace web`,
`npm run test:runtime-logs --workspace web`, `npm run test:retirement --workspace web`
and `npm run test:dispatch --workspace web`. These checks provide no evidence
of live provider readiness or public activation.
