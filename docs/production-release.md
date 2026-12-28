# Production releases from main

The [release workflow](../.github/workflows/production.yml) verifies each
push to `main`. When the candidate is ready, **Wafa-Khan-05** approves
**Production** in GitHub Actions. Wafa can also approve a release she
started. The approved commit fixes the release scope in
[release settings](../apps/web/src/config/releases.json). Both targets share
the same approval, concurrency group, migration transaction and Vercel rollback.

## Console release

With `productionTarget` set to `console`, the workflow deploys the web
app independently of the Linux worker. WorkOS must be configured. Private
imports, database hosting, customer routing and outgoing mail stay off.
Public workloads, source releases and task execution must be enabled
together or disabled together. An open console requires all nine release
checks and distinct source and publisher keys.

The current revision enables manual releases, GitHub pushes and tasks.
An empty worker pool does not block deployment of the app. Customers can
select [plan sizes](service-hardware.md) and queue requests. The console
shows **We’re at capacity** while a request waits for a worker. Waiting
does not reserve compute. The request expires after 15 minutes. A new
request requires a fresh review. The summary lists outstanding worker
checks separately.

The approved runner verifies the enrolled database identity, migration
history, Vercel project and DNS before applying pending migrations. It
builds the console without assigning domains, checks the GitHub App,
database connections and WorkOS callback, then promotes the deployment.
It checks the exact revision, database, expected workload settings and
sign-in redirect. A failed check restores the previous deployment if this
run still owns the live revision. Committed migrations stay in place.

This job receives no host credentials. It leaves the Linux runtime and
recovery worker unchanged. Test sign-in, account switching, project setup
and plan comparison at [NMT Deploy](https://deploy.nmtsolutions.in).
Do not count this as the public workload rehearsal.

## Full platform release

Set `productionTarget` to `platform` in the reviewed launch revision.

1. Verification runs lint, type checks, disposable PostgreSQL tests, native
   tests, image publication tests and a production configuration check.
   The run summary lists the outstanding checks. A push with customer
   workloads explicitly closed in [activation settings](../apps/web/src/config/activation.json)
   reports **Automatic production deployment paused** and skips the deployment
   job. A successful verification alone never indicates a live deployment.
   A manual release with outstanding checks fails. Broken tests, changes
   to reviewed migrations and invalid console settings fail both kinds of run.
   An open launch must pass every check to request approval.
2. The release job checks the [approval for this run](https://docs.github.com/en/rest/actions/workflow-runs#get-the-review-history-for-a-workflow-run),
   the current head of `main`, the clean checkout, Vercel project and production
   connections. It checks binaries, host identity, volume, runtime inputs
   and [Vercel's DNS status](https://vercel.com/docs/rest-api/domains/get-a-domains-configuration)
   for `deploy.nmtsolutions.in` before migrating. The host lock spans the release.
   Open **Release the approved platform with the Linux host lock** for the individual operation
   logs. Each operation also records its result in the run summary. The same
   SSH session must stay open until the installer commits or rolls back.
3. The runner applies all pending reviewed migrations in one PostgreSQL
   transaction. A failed statement, lock timeout, unknown history or changed
   checksum stops the release before configuration or activation. Check the
   ledger before retrying an interrupted commit.
4. After commit, the installer restores missing OS utilities and stages the
   signed-off runtime, manager, builder and recovery worker. Vercel builds
   against the actual production environment [without assigning domains](https://vercel.com/docs/cli/deploy#skip-domain).
   The build checks the [source broker](source-broker.md), the GitHub App
   and webhook, the database and both
   authorities. It builds the console and registers the exact WorkOS callback
   while preserving the default.
5. The installer checks for active executions, switches systemd services
   and verifies the worker, manager and VM runtime. The release then
   [promotes the staged deployment](https://vercel.com/docs/cli/promote)
   and checks the exact commit, database, workload tunnel and source broker at `/api/health`.
   Only the runner holds the random probe credential for that build. A normal
   health request cannot issue a challenge to the manager.

If health checks fail, the workflow attempts to restore its previous live
deployment and the Linux installer restores the previous service files.
It leaves committed migrations in place. Ship backward-compatible changes
first and remove obsolete columns only in a later release. After a connection
loss, check the Vercel production target, `/opt/nmt/current`, the database
ledger and service status before starting another run. Never undo a newer
deployment. For a retry, use **Run workflow** on the current `main` and
approve the new run. An old approval cannot be reused.

## One-time setup

This release shows the three plans for comparison. Keep merchant approval
off and both the rate card and checkout unset in the
[billing settings](../apps/web/src/config/billing.json). No payment keys
are needed. The release check rejects a partial or active payment setup.

- Protect `main` and require review for workflow, release script and migration
  changes. Configure the [production environment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
  with Wafa as the sole required reviewer, main-only deployment and no
  administrator bypass. The runner checks the exact environment and reviewer
  IDs in [the approval check](../scripts/production/approval.mjs). An environment
  with no recorded approval cannot release. Vercel's [direct Git deployment](https://vercel.com/docs/project-configuration/git-configuration)
  for `main` is disabled in the web project so it cannot race the migration.
  A Vercel production build also rejects an unstaged checkout that lacks
  the release manifest generated by the approved workflow.
  Ordinary Git previews display the example only. The paired QA export uses
  its dedicated schema and replaces the example build command, as does the
  approved production export.
- GitHub hosts both jobs on separate Ubuntu runners. Only the approved
  release step receives production secrets. The workflow installs Node,
  Go, the Vercel CLI and a checksum-verified Cloudflare client. Keep
  feature availability in application settings.

## Private release connection

Complete [Cloudflare Zero Trust setup](https://developers.cloudflare.com/cloudflare-one/setup/)
on the account that owns `nmtsolutions.in`. Provisioning needs permissions
to manage tunnels, Access applications, policies and service tokens on that
account. Limit [DNS editing](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel-api/)
to the intended zone. A running connector can report healthy before Access
is ready. Keep its only rule set to `http_status:404` until the policy is verified.

1. Protect `release-ssh.nmtsolutions.in` with a Cloudflare Access self-hosted
   application. Give it a single [Service Auth policy](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)
   limited to a dedicated GitHub release token. Do not allow interactive
   login, bypass rules or unrelated tokens.
2. Configure a dedicated [SSH tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/use-cases/ssh/ssh-cloudflared-authentication/)
   to `ssh://127.0.0.1:22` on the Linux host. Reject all other hostnames with
   `http_status:404`. Install the verified client at `/opt/nmt/tools/cloudflared`
   and its connector token at `/etc/nmt/tunnel.token` as root with mode
   `0600`. Enable [the tunnel service](../scripts/production/nmt-release-tunnel.service).
   Publish only the proxied CNAME from the release hostname to
   `<tunnel-id>.cfargotunnel.com` after confirming the policy. Verify a
   request without credentials is denied and the
   authenticated connection sees the expected SSH host key. Keep port 22
   off the public Internet. The application and the manager use separate
   connections.
3. Use the locked `nmt-release` account with a root-managed authorized
   key restricted to `from="127.0.0.1",restrict`. Grant passwordless sudo
   only for `/usr/bin/python3 -I -u /opt/nmt/tools/host.py`. Install the
   reviewed [installer](../scripts/production/host.py) as root. The runner
   checks its checksum before invoking it. Review and update the installed
   copy whenever the installer changes.
4. Save the following secrets in GitHub's **Production** environment.
   Keep the Cloudflare management and connector tokens out of GitHub.

| Secret                                                      | Value                                                |
| ----------------------------------------------------------- | ---------------------------------------------------- |
| `TUNNEL_SERVICE_TOKEN_ID` and `TUNNEL_SERVICE_TOKEN_SECRET` | Cloudflare Access service token pair                 |
| `NMT_RELEASE_SSH_KEY`                                       | Private key for the dedicated release account        |
| `NMT_MIGRATION_URL`                                         | Direct TLS connection for the migration role         |
| `VERCEL_TOKEN`                                              | Deployment credential scoped to NMT Solutions        |
| `NMT_RELEASE_CONNECTION`                                    | JSON with reviewed connection details as shown below |

For a console release, supply only the enrolled `database` object inside
`NMT_RELEASE_CONNECTION`. The runner also needs `NMT_MIGRATION_URL` and
`VERCEL_TOKEN`. The full platform requires all fields below and the separate
SSH and tunnel credentials.

The host key is the SHA-256 fingerprint of the Ed25519 SSH key in base64
without a prefix or padding. Replace the example database identity and
placeholders with approved values. The [runner](../scripts/production/runner.mjs)
starts a temporary local listener and removes its temporary keys on exit.

```json
{
  "hostname": "release-ssh.nmtsolutions.in",
  "username": "nmt-release",
  "hostKey": "<approved SSH fingerprint>",
  "uuid": "<capacity filesystem UUID>",
  "runtimeDigest": "<SHA-256 of manifest.json>",
  "database": {
    "name": "nmt_production",
    "cluster": "nmt-management",
    "epoch": "<enrolled control epoch>"
  }
}
```

## Workload tunnel

Vercel reaches the production manager through a dedicated Cloudflare Tunnel.
The SSH tunnel is reserved for GitHub Actions. Neither connector serves
customer domains. Leave the preview manager on its own listener.

1. Protect `workloads.nmtsolutions.in` with a self-hosted Access application
   and a single **Service Auth** policy for the Vercel production
   [service token](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/).
   Do not allow bypass, user login or the release runner's token.
2. Create a separate remotely managed tunnel. Set its only origin to
   `http://127.0.0.1:18082` for that exact hostname and the path
   `^/api/v1/node/(preflight|bootstrap|executions|tasks)$`. Require
   [Access validation on the connector](https://developers.cloudflare.com/tunnel/reference/origin-parameters/#access)
   with the team's name and only this application's audience. Reject
   everything else with `http_status:404`. Publish a proxied CNAME from
   the exact hostname to the tunnel's `<id>.cfargotunnel.com`.
3. Install the connector token as root with mode `0600` at
   `/etc/nmt/workload-tunnel.token`. Install and enable the
   [workload service](../scripts/production/nmt-workload-tunnel.service)
   using the verified `/opt/nmt/tools/cloudflared` executable. Check
   `http://127.0.0.1:21982/ready` on the host. This only checks connectivity
   to Cloudflare. The manager starts during the approved Linux release.
   The installer verifies the unit against the reviewed copy, checks token
   ownership and permissions, matches the running executable to the pinned
   binary and requires a ready connection before migrations. It repeats
   those checks after staging and during the Linux health check. The
   existing connector stays up across releases and rollbacks.
4. Set the protected Production value of
   [`WORKLOAD_NODE_CONNECTIONS`](private-node-placement.md#management-connections)
   in Vercel. Store the Access pair inside the matching node record.
   Never copy the connector token or Cloudflare management key into Vercel.
   Rotate the Access pair before expiry and verify the new deployment before
   revoking the old pair.

The release first verifies that an anonymous HEAD to the preflight path
returns 403. A second HEAD uses the Vercel credentials and checks the
manager's signed response against its enrolled receipt key. Neither request
starts work. A failed tunnel check triggers the normal rollback procedure.
The [source broker](source-broker.md) uses a separate Access application
and a separate management VM. Its HTTP API does not run on the workload
listener.

Before first activation, use `node-manager check-workload-tunnel` on a
free loopback port 18082 with the manager's credentials and a restricted
service account. It answers only the signed preflight HEAD challenge.
Run the SDK tunnel check and stop the listener. It exits after one minute
and cannot accept enrollment, start work or supervise executions.

## Private preflight peer

The workload host checks an independent TLS listener on the existing
management VM. The VM initiates WireGuard through QEMU user networking
to the host gateway on UDP 51946. Only loopback can reach that port.
The link routes one address each way and permits only host-initiated
TCP connections to the VM on 443. Both ends drop forwarding.

1. Install WireGuard tools, nftables and Python 3 on both machines. Choose
   two unused private IPv4 addresses outside all existing networks. In
   root-only `/etc/nmt/private-peer`, write each machine's address to
   `local` and the other address to `peer`, without a prefix or port.
2. Generate a unique WireGuard key on each machine at
   `/etc/wireguard/nmt-peer.key` with mode 0600. Exchange public keys over
   the verified management connection. Store the remote key in `peer.pub`.
3. On the VM, create a self-signed server certificate with the VM's link
   address as its IP SAN and CA set to false. Keep `peer.key` on the VM.
   Install `peer.crt` in the private peer directory on both machines.
   Replace both certificate copies before expiry and restart the VM's TLS
   service. The manager trusts this certificate only for the configured IP.
4. Install [private-peer.py](../scripts/production/private-peer.py) in
   `/opt/nmt/tools` and the [link unit](../scripts/production/nmt-peer@.service)
   in `/etc/systemd/system` on both machines. Install the
   [TLS unit](../scripts/production/nmt-peer-tls.service) on the VM only.
   Reload systemd. Start `nmt-peer@host` on the host and `nmt-peer@vm`
   followed by `nmt-peer-tls` on the VM.
5. Set the approved `preflight.json` network peer to the VM address on
   port 443. Run `node-manager check-host` and check the TLS result.
   Verify SSH over the link is blocked. Enable the units at boot after
   validation. For rollback, stop and disable the TLS unit first, then
   each link unit. Keep the original management SSH forward available.

The installer checks the approved address and TLS 1.3 handshake before
migrations and activation. This check cannot authorize an execution profile
or prove that a customer app is reachable.

## Database

Use a dedicated production primary with a unique cluster name and a direct
TLS-verified PostgreSQL migration connection. The credential file contains
the URL only. Keep DDL permission off the web and recovery roles. The
[migration manifest](../scripts/production/migrations.json) pins the shared
SQL by folder name and SHA-256 of the UTF-8 file normalized to LF. Append
new entries in order and review each SQL change with its pin. Keep transaction
control in the release runner. Production has its own
`public."_NmtProductionMigrations"` ledger. The release never runs Drizzle
generation, resets data or imports preview records.

Only omit `epoch` for the initial schema on an empty verified primary. The release stops
after initialization for independent [authority enrollment](control-plane-recovery.md)
and runtime grants. Supply the resulting epoch before a new approved run.
An existing schema without a verified ledger or a database containing the
private preview schema is refused. Reconcile it independently before release.

### Neon

The new Neon account uses `nmt_platform` for the production console and
`nmt_preview` for QA. The preview schema and its migration history belong
only in the QA database. Keep separate logins for the production migration
runner, production console and preview. Revoke public database access
on these two databases before granting each login access to its own target.
Keep both legacy database URL slots scoped to the same environment in Vercel.

Use independent [Neon projects](https://neon.com/docs/manage/projects) for
recovery and secret management. Customer application data stays separate.

| Connection                       | Purpose                                                                     |
| -------------------------------- | --------------------------------------------------------------------------- |
| `PROD_DATABASE_URL`              | Accounts, projects, deployments, usage and billing                          |
| `CONTROL_AUTHORITY_DATABASE_URL` | Checks which copy of the platform database can serve traffic after recovery |
| `SECRET_AUTHORITY_DATABASE_URL`  | Checks which encrypted secret versions are current                          |

Before enrollment, verify each project's primary using a read-only connection.

```sql
SELECT current_database(), pg_is_in_recovery(), name, context, setting
FROM pg_catalog.pg_settings
WHERE name IN ('neon.tenant_id', 'neon.timeline_id');
```

The release binds the production database to the server's tenant and timeline
using [the shared identity check](../packages/database/src/access-layer/cluster-identity.ts).
Both settings must be present with `postmaster` context. The connection
profile stores `neon-<tenant>-<timeline>` in the cluster field. A restored
branch has a different timeline and cannot take over using copied records.
Keep all three primary connections on distinct tenants. Additional branches,
database names or pooled aliases on the same tenant cannot provide independent
recovery. On standard PostgreSQL the identity remains `cluster_name`.

Use a [direct connection](https://neon.com/docs/connect/connection-pooling)
to the platform project for `NMT_MIGRATION_URL` with a dedicated migration
role. The runner requires [full TLS verification](https://neon.com/docs/connect/connect-securely)
and enables channel binding when the server offers it. Grant application
roles only the access required by the console and recovery worker.

## GitHub App

Use the existing GitHub App for [repository connections](github-connection-ownership.md)
and [push deliveries](automatic-releases.md). Keep `GITHUB_APP_CLIENT_ID`,
`GITHUB_APP_CLIENT_SECRET` and `GITHUB_APP_WEBHOOK_SECRET` in Vercel's
Production environment. The web release checks all three. Keep these
credentials out of the Linux recovery worker and GitHub Actions.

The [build check](../scripts/production/github-app.mjs) authenticates as the
App and checks its ID, slug, OAuth client ID, repository contents access
and Push subscription. It reads the [webhook configuration](https://docs.github.com/en/rest/apps/webhooks#get-a-webhook-configuration-for-an-app)
without changing it. GitHub masks the secret. A signed delivery is still
needed to verify the value, and a real installation must exercise OAuth.

For the first rollout, coordinate a cutover window if the previous console
cannot handle these routes. Configure the App before the staged Vercel build.
Set the first OAuth callback to `https://deploy.nmtsolutions.in/connect/github`
and request user authorization during installation. Deliver **Push** events
as JSON to `https://deploy.nmtsolutions.in/api/github/push` using the matching
webhook secret. After promotion, verify a test installation and a signed
delivery. Review any failed deliveries from the cutover window.

## Linux host

Mount the dedicated ext4 volume by UUID at `/var/lib/nmt/capacity` with
`nodev,nosuid,prjquota`. Keep the mount and `checks` root-only. Release
never formats a disk. Supply root-only `/etc/nmt/manager.env` with the
verification keys and local receipt key from [node enrollment](node-enrollment.md).
Supply `/etc/nmt/recovery.env` with the worker's production connections
and secrets. The console and worker both require the [artifact connection](private-artifacts.md).
The [notification worker](owner-notifications.md) needs a sender key,
WorkOS credentials and the webhook signing secret. The console receives
only the signing secret for email.
Keep the archive credentials and recovery key with the backup broker.
Files ending in `.pending` are staged inputs and do not start services.
Keep those files separate from the runtime pack and Vercel.
The worker derives the app zone and console callback from the same pinned
site configuration as the console. Keep the web session password and GitHub
App private key out of the recovery service.

For a protected rehearsal, run the packaged `worker.cjs --check-connections`
as the recovery service user with its pending connections. This checks the
worker configuration and reads the enrolled database identities. It exits
without starting recovery, writing a readiness marker or sending mail.
Use the staging WorkOS key pair only for testing. Before public admission,
match the worker's WorkOS environment to the production console. Verify
the callback again and keep preview accounts separate.

The manager listens on loopback port 18082 behind the [workload tunnel](#workload-tunnel).
The provisioner and the [Kata canary](../scripts/production/canary.py) are
independently reviewed executables. The canary uses a dedicated containerd
service and a read-only diagnostic guest. Its service has fixed CPU, memory,
file and task limits. Reserve those resources before assigning workloads.
The supervisor refuses to replace an existing task. After an interrupted
launch inspect the `nmt-preflight` namespace and PID files before recovery.

Keep the reviewed runtime under `/opt/nmt/runtime/<runtimeDigest>/` owned
by root. Pin its manifest digest independently in root-only
`/etc/nmt/runtime.digest` and in the protected GitHub connection. The
directory contains the exact [runtime file list](../scripts/production/host.mjs)
and a `manifest.json` mapping each filename to a lowercase SHA-256 digest.
Use the reviewed containerd and Kata configurations, runtime payloads,
node identity and execution approvals. The installer cross-checks the
bundle and executable digests. It refuses to overwrite a different unmanaged
runtime. Run [bounded execution checks](bounded-executions.md) and revalidate
kernel changes before approving a new baseline. Installation cannot sign
off on its own isolation or capacity.

### Kata process limits

Place the pinned `containerd-shim-kata-v2` and `kata-containers.img` files
in `<private-directory>/pid-runtime/` on the Linux host. Keep them together
as private release artifacts. The [preparation script](../scripts/production/prepare_runtime.py)
checks both SHA-256 digests. Missing, linked or mismatched inputs stop preparation.
The release uses `/opt/nmt/bundle` for both files and leaves the stock installation
under `/opt/kata` intact.

For an independent rebuild, start from Kata 4.3.1 at
`03cf2ec06a5d302f23af811744f6bcea49988bfb`. Preserve the OCI process limit
when the runtime-rs container manager filters guest resources. In the protocol
conversion from gRPC to OCI, copy the PID controller when `has_Pids()` is true.
Build the Rust shim and the guest agent from the same patched source with
locked dependencies. Include `seccomp`, `agent-policy` and `init-data` in
the agent. Replace only `/usr/bin/kata-agent` in a copy of the upstream
Ubuntu image, verify the installed bytes and run a read-only filesystem check.
Image metadata can change the digest on rebuild. Review and retest any new
pair before changing the pins. See [bounded executions](bounded-executions.md)
for the remaining acceptance criteria.

To prepare the review inputs on the Linux host, run
`python3 scripts/production/prepare_runtime.py <private-directory>` with
Python 3.14. Keep `canary.py` and `nmt-workload-tunnel.service` alongside the preparation script. The tool
verifies the archive and OCI digests, extracts only the named files, disables
Kata annotation overrides, restores the tested guest overhead, preserves the
file descriptor limit for virtiofsd and validates both containerd configurations.
Review the supervisor digest alongside the other runtime files. The PostgreSQL
binary is an inventory copy from the approved image. It runs inside the
guest with the image's libraries. Keep `inventory.json` for review. It does
not authorize execution or replace the signed-off release manifest.

Run `npm run release:production -- --plan` for local configuration checks.
Run `npm run release:production -- --prepare` for an inactive host rehearsal.
For this local rehearsal keep a separate `~/.config/nmt-paas/production.json`
outside the checkout with `host`, `username`, `hostKey`, `uuid` and a
`privateKeyFile` or `passwordFile` reference. An operator may supply a
separate `sudoFile` reference if needed. The rehearsal builds and tests native binaries,
prepares directories and OS utilities, and reports missing host prerequisites.
It never runs migrations, starts production services or changes traffic.
Run `npm run test:production` for isolated migration and deployment tests.

## Console and customer apps

Use the [production hostnames](../apps/web/src/config/production-sites.ts).
The WorkOS callback is `https://deploy.nmtsolutions.in/api/auth/callback`.
The customer zone is `nmtsolutions.in`. Publish only specific approved app
records, such as `app1.nmtsolutions.in` and `app2.nmtsolutions.in`. Keep the
apex, `www`, `leadrelay`, `deploy` and all other existing sites out of app
ingress. Never point a parent wildcard at the workload host.

Each numbered name still needs the [DNS proof](service-domains.md), an
active service in its owner's production environment, a current release
and an exact guest attachment. The console and apps share a parent site.
Check sibling-site isolation, including every existing NMT site's cookies
and cross-origin controls, in the independent assessment before admitting
untrusted code. The console uses host-only session cookies and checks the
exact management origin for writes.

Run `npm run check:production --workspace web` with the intended production
connections. It reads configuration without contacting providers or changing
the database. A successful check cannot establish physical database separation,
provider permissions or live readiness. Verify the [control authority](control-plane-recovery.md)
and [secret authority](scoped-secrets.md) independently. Check every offered
profile and complete the [release matrix](release-verification.md),
[independent review](operational-readiness.md) and
[first customer rehearsal](first-customer-rehearsal.md).

Only the approved workflow starts the full production release through the runner.
DNS, node enrollment and independent admission decisions stay separate.
The trusted Docker setup remains available as `npm run release:private`.

After deployment, use a new owner account to create a project, connect
GitHub under **Source**, select hardware and release the service. Confirm
the HTTPS response, allowance debit and denial from a second account.
Check that an unsuccessful replacement leaves the previous version serving.
