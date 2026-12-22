# Inspecting an existing deployment

## Acceptance boundaries

- The primary test drives the existing console in Chromium. Sign-in, navigation,
  status after reload, bounded history, live output, loss of access and provider
  failure cross the actual Next.js, tRPC, database and stream boundaries. This
  does not verify the live identity provider or a real workload host.
- Supporting API and SDK tests check cursor validation, denial, wire compatibility
  and release of upstream HTTP subscriptions. They cannot verify presentation or
  browser navigation.

## Run the browser test

Use Node.js 24 or later for the fixture's disposable resource stack. From the
repository root, run `npm ci`, then `npx playwright install chromium` and
`npm run test:console`. A locally installed Chrome also works when the
Playwright browser is absent. The phone and desktop captures appear under
`apps/web/.next/console-results`. Run `npm run test:runtime-logs` for the
supporting host, SDK and forwarding route tests.

The [worker fixture](../apps/web/test/console/fixture.ts) starts a temporary
copy of the console with the regular Next.js routes and AuthKit middleware.
It copies source files without local environment files and supplies isolated
connection settings and synthetic credentials. It renders the same locally
bundled fonts and icons as the console. The browser clicks **Log in** and follows the provider redirect
and callback. The [loopback providers](../apps/web/test/console/providers.ts)
serve a signed test token, its public key and the authenticated runtime stream.
There is no fixture route or authentication switch in the application.

The worker applies development migrations to a disk-backed PGlite database
behind a loopback PostgreSQL socket. Project 1 owns the catalog app with
deployment 11 and 101 build records. Deployment 12 deliberately has a different
owner on that same app. Project 2 and deployment 21 belong to the other user.
Reload reads persisted status. Tests write provider frames and observe the
actual HTTP connections closing. Playwright pauses the browser clock while
the test transfers project ownership, then advances it to resume polling.
The server's authorization check runs independently. Teardown stops Next,
closes sockets and the database, and removes the temporary directory.

## Threat boundary

- **Browser to console.** Only an authenticated owner may read app status,
  selected deployment history and current runtime output. AuthKit supplies the
  user for each request. Its session cookie follows the existing AuthKit
  lifetime. URL identifiers and cursors grant no authority. Missing sessions
  are unauthorized and inaccessible resources appear missing. An unavailable
  explicit selection never falls back to another deployment.
- **Console to database.** The server holds the existing pool credentials.
  Each lookup checks the active project owner and app creator. Deployment
  queries also check the active deployment's app, creator and owner. The
  [history limits](bounded-deployment-log-history.md) bound the page size,
  projected message and retained browser output. A read failure or a ten-second
  deadline ends the operation with a safe error. The existing driver may
  finish a query after the caller stops waiting.
- **Console to host.** The SDK uses the existing server-held host key until
  rotation. Only the selected successful deployment ID crosses this boundary.
  The response owns the subscription and a check of that same deployment
  every 2.5 seconds. Revocation takes effect on the next check, subject to
  database latency. Loss of eligibility, a failed check, a failed handshake
  after 15 seconds or a disconnected browser closes the subscription. Session
  authentication runs again on a new request. This check covers changes to
  resource ownership and active state, not midstream identity-provider logout.
- **Host to browser.** The console forwards [typed events](runtime-log-protocol-and-reconnect.md)
  through a bounded queue. Unexpected provider diagnostics become a generic
  error. Workload log text is untrusted and may itself contain sensitive data.
  A slow consumer that exhausts the queue must reconnect. Reconnect selects
  the current runtime and leaves persisted history intact.

This read-only journey leaves public workload admission and unverified
integrations disabled. It makes no changes to capacity, metering, plan limits,
log retention or activation gates. The fixtures do not exercise live WorkOS,
Docker or customer infrastructure.
