# Service client access

## Acceptance boundaries

- The [console browser harness](console-status-and-logs.md) checks what the
  owner can issue, copy once, use, inspect after reload, rotate and revoke.
  The browser uses disposable identities and services on loopback. It cannot
  verify hosted WorkOS, ingress or a real execution environment.
- HTTP contract checks use the same management and service endpoints to
  cover mismatched scope, authority, stale updates and denial. They cannot
  verify how the console presents a result.
- The disposable PostgreSQL adapter provides expired and retired fixtures
  and checks the storage contract. PGlite does not prove multi-host locking
  behavior or the security of production backups.
- With `AUTH_TEST_DATABASE_URL` pointing to a disposable local PostgreSQL
  database, run `npm run test:auth --workspace web` to verify that concurrent
  requests can issue or rotate a given credential only once.

## Owner workflow

Open the app under **Projects**, select **Access**, then **Issue credential**.
One client credential covers that project, production environment, app and
deployment status read for 30 days. Copy the secret to a secret manager
before closing the dialog. **Check access** makes the same cookie-free read
as a client. The response shows the last deployment result. It does not
check runtime health. Only a successful read updates **Last used**.

**Rotate** replaces the current secret immediately and starts a new 30-day
period. Update the consumer with the replacement. **Revoke** ends access
without replacing the secret. Expired and revoked credentials can be replaced
with **Issue credential**. If a response is lost, reload Access. Rotate or
revoke an active credential whose secret you could not save.

## Service client

Use the console origin and the path in **API details**. Send a GET to
`/api/projects/{projectId}/services/{serviceId}/production/status` with
`Authorization: Bearer <secret>`. Omit cookies, query parameters and redirects.
The only result is `deployment`, either null or the latest active production
deployment's ID and status. Its owner and creator must both match the
current project owner and app creator. A denied request returns an empty
403 response. A database failure returns 503.

## Verification and lifetime

Only an active [console session](console-sessions.md) for the owner can
manage the credential. The console origin and JSON checks apply to all
changes. Service client authority is independent of the owner's browser
session. It grants no execution, worker, provider or administrator access.
Both routes require an active app and project with matching ownership.
Retiring either resource blocks access immediately. Deleting it removes the
stored verifier. [Disposable target cleanup](disposable-targets.md) checks
each credential's owner, project and app before removing it.

The issuer draws 32 random bytes. PostgreSQL stores a SHA-256 verifier of
the entire secret, never the recoverable value. The database clock sets
and checks expiration. The public UUID changes with each replacement.
Changes target the observed UUID, so a stale rotation or revocation
cannot apply to a newer secret. The latest generation retains its use and
revocation times until replaced. Successful verification and the status
read share a transaction. On timeout the database may still complete the
operation. Check the saved state before retrying.

Keep Authorization headers and issuance and rotation responses out of
ingress logs and traces. The console disables caching and keeps the
secret in the copy dialog's memory. Copying places it on the clipboard.
The fixture substitutes an in-memory clipboard and disables trace, video
and screenshot capture for these scenarios.

Run `npm run test:console` from the root. Hosted identity still requires
P15 verification and public workloads remain disabled.
