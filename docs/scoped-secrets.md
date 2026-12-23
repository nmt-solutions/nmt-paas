# Production service secrets

## Approved acceptance boundaries

- The [console browser journey](console-status-and-logs.md) is primary.
  A synthetic owner saves and edits public frontend configuration and
  private bindings, reloads, checks access and sees denials for a sibling
  service and after losing ownership. Check desktop and phone layouts,
  masked entry, exact private multiline paste and rejection of pastes that
  would be truncated or joined in a single-line field. Disable traces, screenshots and
  video. This cannot establish encryption, lock ordering or disposal.
- The authenticated HTTP route checks session, scope, service kind, command
  validation, metadata-only private reads and safe errors. It cannot prove
  persistence or key custody.
- The server delivery adapter with disposable loopback PostgreSQL checks
  environment, version, consumer and operation authority, concurrent writes,
  copied ciphertext, audit rollback, retirement and disposal on success,
  failure and cancellation. Compare synthetic values without printing them.
  These checks do not run customer code or verify live key custody.
- Import and worker workflows check replay and observe the temporary builder,
  committed image, runtime and diagnostics through the Docker fixture. This
  covers accidental inheritance but cannot validate a real sandbox or image.

## Owner workflow

In **Projects**, choose **Secrets** on a production service. A frontend
also offers **Public configuration**. Only values entered in that editor
are intended for visitors. Public values are single lines, editable and
readable by the current owner. The console rejects multiline or oversized
pastes into names and public values. No private value can be converted into
a public one. Names such as `NEXT_PUBLIC_TOKEN` and `VITE_TOKEN` grant
no access. A public and private name cannot coincide on the same service.

Enter a private value under **Secret value**. Names use letters, digits and
underscores, start with a letter or underscore and have at most 128
characters. Values are nonempty and limited to 16,384 UTF-16 code units.
Paste a multiline value directly into the masked field. The form preserves
line breaks, including a final newline. Choose **Clear** to discard the
paste. An oversized paste is rejected in full.

Choose **Used by** and **Save secret**. Each private version has one
access setting. Use a separate credential for each purpose.

| Setting        | Available on           | Intended use                                                              |
| -------------- | ---------------------- | ------------------------------------------------------------------------- |
| No access      | All services           | Owner verification only. This is the default for existing and new values. |
| Build only     | Frontend, backend, job | Private build input, excluded from public configuration                   |
| Server runtime | Frontend, backend      | Server process only                                                       |
| Job tasks      | Job                    | Task execution only                                                       |

**Access** creates a new version with the same value and a different
consumer. **Update** replaces the value and keeps its binding. A concurrent
edit requires reviewing the latest version before retrying. If a reply is
lost, reopen the dialog to inspect the saved version. Neither action starts
or changes a workload. NMT credentials for identity, source access, image
publication and encryption are managed separately. They are never available
as service bindings.

**Check** exercises a temporary delivery to the management verifier for
the saved consumer and version. Only that operation is currently available
for these service definitions. It cannot run a build, start a server,
execute a task, contact a provider or reveal a value. Workload admission
and isolated publication remain separate gates. Future workload adapters
must establish execution authority from an admitted operation of their own.
A saved binding, submitted operation ID or client credential is insufficient.

## Access and storage

Apply the additive `service_secrets` and `service_configuration` migrations.
There is no import, backfill or re-encryption of existing values. The
server takes the shared project lifecycle lock, locks the active owner
and checks membership, creator, kind and production environment before
each operation. The project row lock serializes claims across the private
and public namespaces. The separate `FrontendConfiguration` table stores
public values. Each secret has a stable ID in `ServiceSecrets` and one
immutable `ServiceSecretVersions` row per accepted version. Retirement
blocks access. [Disposable initialization](disposable-targets.md) checks
both parents, removes public rows, counts each secret once and removes
all its versions.

The HTTP route requires an authenticated management session and rejects
bearer credentials. GET returns service kind, production environment ID,
public configuration and private metadata. POST uses a strict command
schema and an empty response. Private inputs bypass query and mutation
caches. Both replies prohibit caching.

A check compares the requested purpose with the current stored binding
and the service kind. A mismatched owner, scope, version or purpose cannot
obtain material. A committed `SecretAccessEvents` ID identifies the
operation. A server-selected receiver may take the exact version once
during that check. The scope clears the buffer and invalidates the
redacted handle on completion, failure or cancellation. A receiver
deliberately copying its input can still disclose it. JavaScript cannot
guarantee erasure of strings in request parsing or external libraries.

Lists, private creates, updates, access changes and checks require a
transactional audit. A failed audit prevents a committed change or release.
Events record the actor, operation, time and scope, plus the secret version,
key version and consumer when applicable. They survive disposable cleanup.
Protect events against mutation and retain them for the catalog's 365-day
security audit period.

## Key custody

Supply the existing 32-byte hex `ENV_ENCRYPTION_KEY` through protected
server credential delivery. Keep the root and its recovery copy under
separate access controls outside PostgreSQL, application images, ordinary
backups, logs and workload credentials. Disable request body capture on the
console path. The existing import and worker key and dispatch fingerprint
must remain stable. Version 1 derives a separate AES-256-GCM key with
HKDF-SHA-256. Each version gets a fresh 12-byte nonce and a full 16-byte
tag. Authenticated data includes the private consumer purpose, owner, project,
service, production environment, secret ID, name, version and key version.
Unbound versions retain the original verifier purpose. The separate
[legacy import path](deployment-environment-credentials.md) has no access
to these rows.

Verify real custody, restore controls and execution isolation separately
before activation. The loopback tests use disposable credentials only.
Run `npm run test:console` from the root. After building the database and
API SDK, set `AUTH_TEST_DATABASE_URL` to disposable loopback PostgreSQL and
run `npm run test:auth --workspace web -- tests/scoped-secrets.test.ts`.
