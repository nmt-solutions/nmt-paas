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

### Production source settings

- The primary browser journey follows an owner from **Projects** to each
  code service, saves different source settings, reloads and checks the
  deployed branches and retained commands. It covers returning from GitHub
  to the same service, empty and imported projects, phone layout and denied
  repository access. It cannot establish transaction ordering.
- Authenticated tRPC and disposable PostgreSQL check current ownership,
  production-only writes, rollback and the absence of deployment or compute
  changes from saving settings. These checks cannot assess presentation.
- The GitHub HTTP fixture covers installation membership, exact branch
  resolution and commit access failures. Only synthetic repositories and
  loopback services are used. Hosted GitHub access still requires P15.

## Create a project

Choose a service from the empty dashboard or select **New project**.
Enter a name and choose any services you need. Leave every card unselected
to start empty. In **Projects**, use **Add service** to fill
an open slot or add another job service. Each project can have one
frontend, one backend, one database and any number of job services.
Project and service names are single lines of up to 80 characters.

Selecting a frontend, backend or job service immediately shows **Connect GitHub**
or the repositories already shared with the console. If the GitHub App is
already installed, choose **Use existing installation**. In the same tab, the
console restores your project and service choices after authorization. This
uses tab storage scoped to the signed-in owner. See [GitHub connections](github-connection-ownership.md).

Choose **Frontend repository** and **Backend repository** separately.
Selecting a repository for one service leaves the other unchanged. For a
monorepo, select the same repository twice and set **Source root** to the
corresponding folders, for example `apps/web` and `apps/api`. Each service
can follow its own branch. Leave **Deployed branch** blank to follow the
default branch. You can also connect a repository later.
**Create project** and **Save** verify selected repositories and
branches before saving all choices together. A failed check leaves the
project unchanged.

The console shows **Not running** for these definitions. Creating them
does not issue credentials, allocate hardware, queue deployments, charge
fees or add compute. Where private imports are enabled, the separate
**Import from GitHub** tab retains the existing import workflow. Switching
back to **Choose services** keeps the current draft.

**Shared limits** opens [Account](account-plan.md). The Free plan has no
account-wide project, app or job-service count cap. Its 200 monthly
CU-hours cover all projects, including databases. The console shows
the separate compute, storage, transfer and rate limits from
[catalog 2026-11-07.3](config/platform-defaults.v1.json). See
[service hardware](service-hardware.md) for the shared storage and hourly
creation limits.

## Choose a deployed branch

Every project has one **Production** environment, including empty projects
and [GitHub imports](first-import-operations.md). The database assigns a unique,
required production environment ID on the project itself. Its lifetime matches
the project. This release provides no preview or staging creation.

In **Projects**, choose **Connect repo** on a frontend, backend or job service.
Use **Source** to change an existing selection.
Connecting GitHub in the same tab reopens that service's settings. If the
browser blocks tab storage, return to **Projects** and reopen **Source**.
Select a repository. Keep **Use default branch**
checked to follow the repository default or clear it and enter an exact
branch name. Use `.` for the repository root or a relative directory such
as `apps/web`. Expand **Build and run settings** to set a Node.js version
and the install, build and start commands you need.
Leave unused commands blank. Keep credentials out of commands.

**Save source** checks the current owner's GitHub installation, repository
membership, exact branch and readable commit. The project shows the branch
resolved at the last save. Reopen **Source** to see the saved settings and
short commit ID. A failed check leaves the previous settings intact. Saving
does not run commands, request a deployment or change the account allowance.
Automatic releases from branch pushes belong to Story 26.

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

`project.saveSource` takes a project ID, service ID, repository ID, branch
(null for the default), directory and commands. The server resolves the
repository name and commit through GitHub outside the transaction. It checks
the project lifecycle, owner, service membership, creator and active GitHub
connection again at the write. A single update replaces that service's
source settings. Retirement and initialization apply to the whole definition.
The saved commit records what was verified at save time. Later release
requests must check current access and resolve the branch again.

Run `npm run test:console` for the browser journeys. Run
`npm run test:auth --workspace web` with `AUTH_TEST_DATABASE_URL`
pointing to disposable loopback PostgreSQL for the simultaneous writes,
ownership and rollback checks. Run `npm run test:import --workspace web`
with a separate disposable loopback `IMPORT_TEST_DATABASE_URL` for production
domains, environment variables and import rollback.
