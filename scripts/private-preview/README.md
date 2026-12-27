# Preview deployments

Open **Dashboard → Preview deployments** with the paired, verified WorkOS account. Choose **Build and deploy** or **Redeploy**. Once the app is running, open it through the SSH forward, test it and select **Mark passed** or **Mark failed**. Each build starts with **Awaiting QA**. Recent deployments keeps the last six results. A stale tab or automation key cannot approve a newer deployment.

## What runs where

The console stores requests and reviews in the dedicated preview schema. A PostgreSQL notification wakes one signed outbound HTTPS request from the Linux host. The host renews it after four minutes or after an event. This keeps a Vercel function and a database connection open while idle. The console saves requests before notifying and replays undispatched requests on reconnect.

The private host submits each job to the production API queue handler over a Unix socket. Production and preview share the BullMQ queue code, deployment consumer, Docker executor, release-built builder image and publication logic. Preview has separate PostgreSQL and Redis instances, a private Docker VM, Traefik and a loopback registry. It clones a Git bundle made from a reviewed export, then runs npm install, build and start commands. This profile does not exercise GitHub installation access, GHCR, public DNS, TLS or public tenant admission. Only approve trusted applications. Builds and running apps have outbound network access.

## Release the host

The paired Linux account owns `~/.local/share/nmt-preview`. Keep its keys, connection settings, data and VM disk outside the workspace. A host needs user systemd with lingering, QEMU, the approved Kata kernel, Bubblewrap, OpenSSH, Python, Git, curl and ext4 tools. Provision the host identity, Node and npm, the signed node manager, the local database cluster and Redis settings once. The release validates these inputs. It stops on a missing identity, an incompatible version or a failed health check.

Stage the worker, API and package sources under `web`. Set the exact protected Vercel preview origin in `replica/connection.json` on the host. Use a JSON object with a single `origin` field. Keep the automation credential in `keys/private-app-access` and the reporting key in `keys/private-app-host.pem`, both mode 0600.

```sh
cd ~/.local/share/nmt-preview/web
../libexec/node ../private/npm/bin/npm-cli.js run release:preview
```

On a paired host this command checks PostgreSQL, Redis and the node manager, restores missing database binaries from the verified package cache, applies the execution schema, provisions the VM if absent, starts Docker and installs the router, registry, Buildx and builder. It verifies the approved sources and running routes before accepting the release. Repeating an unchanged release checks health without restarting the worker. The old 15-second polling service is deprecated and must stay disabled after migration.

For a trusted private Docker host use `npm run release:private`. It uses the existing Compose setup, prepares the same builder and waits for Redis health before starting the worker. Run the release before using a worker that references a new builder version. Change the image tag in `apps/worker/src/deployment/builder.json` when changing its base digest or tools.

For signed-up customers follow the [production release guide](../../docs/production-release.md). Private imports, their queue recovery and the preview host pairing stay closed on the public console.

## Release the web app

Review new SQL in both the production and preview migration manifests.
Keep the existing preview hashes intact, including their original line
endings. The paired preview build verifies the exported SQL and applies
only pending migrations in its isolated schema. A changed receipt, a
different database binding or a SQL error stops the build and rolls back
the transaction. The ordinary Git preview does not run these migrations.

From the repository root, stage an isolated upload directory outside the checkout. Supply only the host and operator public keys and verified email hash in the pairing file.

```sh
npm run stage:preview -- /path/to/public-pairing.json /path/to/new-upload
```

The staging command exports the tracked web build inputs and applies the preview origin, session and database settings. A conflicting profile stops the export. Deploy only that directory to the linked NMT Solutions web project's **Preview** environment. The Vercel build checks its target, verifies the schema and migration ledger, builds the console and registers the exact callback while preserving the WorkOS default. The preview schema shares the existing database role. Keep the host off the production queue and database.

## Approve a source

Use a reviewed directory with a lockfile, `npm run build` and `npm start`. Serve HTTP on port 3000 with a successful response or redirect at `/`. Exclude secrets, sockets, links and local caches. The host accepts up to four apps with distinct loopback ports between 18100 and 18199.

```sh
cd ~/.local/share/nmt-preview/web
../libexec/node scripts/private-preview/approve.mjs my-app /absolute/path/to/export 18101
../libexec/node ../private/npm/bin/npm-cli.js run release:preview
```

## Verify

```sh
npm run test:setup-diagnostics
npm test --workspace worker
cd apps/web
node --experimental-test-module-mocks --import ./tests/server-only.mjs --import tsx --test tests/private-apps.test.mjs
```

The worker integration tests require a disposable PostgreSQL cluster and a local Redis executable. The route test uses an in-memory PostgreSQL instance and generated keys.
