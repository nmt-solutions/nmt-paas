# Projects and optional services

## Approved acceptance boundaries

- The [console browser harness](console-status-and-logs.md) is primary.
  A synthetic owner creates empty, single-service and mixed projects,
  adds services, reloads and checks the saved state and shared limits.
  This verifies navigation and presentation but cannot prove lock ordering.
- Authenticated tRPC and disposable PostgreSQL tests cover validation, current
  ownership, concurrent singleton claims and rollback. They check saved
  definitions, monthly grants and deployment effects. They cannot establish
  the usability of the console.
- Loopback providers exercise the existing import and sign-in paths. Fixtures
  cannot verify hosted identity, billing, infrastructure or workload isolation.
  P15 and public self-service workload admission stay closed.

## Create a project

Select **New project**, enter a name and choose any services you need.
Leave every box unchecked to start empty. Select **Create project** to
save your choices together. In **Projects**, use **Add service** to fill
an open slot or add another job service. Each project can have one
frontend, one backend, one database and any number of job services.
Project and service names are single lines of up to 80 characters.

The console shows **Not running** for these definitions. Creating them
does not issue credentials, allocate hardware, queue deployments, charge
fees or add compute. The **Import from GitHub** tab loads repositories only
when opened. Switching back to **Choose services** keeps the current draft.
Connecting GitHub leaves the page and returns to the import tab. Deployments
still require separate admission. Existing imported apps keep their identities
and are not reclassified into service types.

**Shared limits** opens [Account](account-plan.md). The Free plan has no
account-wide project, app or job-service count cap. Its 200 monthly
CU-hours cover all projects, including databases. The console shows
the separate compute, storage, transfer and rate limits from
[catalog 2026-11-07.3](config/platform-defaults.v1.json). Story 11 covers
catalog loading and enforcement of creation rates and aggregate limits.

## Persistence and concurrent changes

The authenticated `project.create` and `project.addServices` mutations
derive the owner from the session. Adding services takes a shared project
lifecycle lock and checks the current owner under a row lock. Retirement
and [disposable initialization](disposable-targets.md) take the exclusive
lifecycle lock. A retired project hides its definitions. Initialization
checks all creators before committing removal.

The database enforces uniqueness by project and kind for every type
except jobs. A conflict rolls back the entire request. The console
refreshes the occupied slots and lets the owner review unsaved choices
before retrying. Project lists only include definitions created by the
current owner.

Run `npm run test:console` for the browser journeys. Run
`npm run test:auth --workspace web` with `AUTH_TEST_DATABASE_URL`
pointing to disposable loopback PostgreSQL for the simultaneous writes,
ownership and rollback checks.
