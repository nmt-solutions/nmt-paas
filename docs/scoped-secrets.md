# Production service secrets

## Approved acceptance boundaries

- The [console browser journey](console-status-and-logs.md) is primary.
  A synthetic owner creates and updates a secret from Projects, reloads,
  checks access and sees a safe denial after losing access. Check phone
  layout, masked entry, exact multiline paste and metadata-only responses.
  Disable traces, video and screenshots. The browser cannot establish
  encryption or lock ordering.
- The console HTTP boundary checks session, service and input policy,
  including foreign IDs and attempts to request a value. It cannot establish
  durability or key custody.
- The server secrets adapter and disposable loopback PostgreSQL check
  authenticated recovery by the authorized consumer, isolation from project
  environment variables, copied ciphertext, wrong context and key, concurrent
  saves, audit rollback, retirement and disposable cleanup. Use synthetic
  material and compare results without printing values. These tests give no
  evidence of live key custody, provider activation or workload isolation.

## Owner workflow

In **Projects**, choose **Secrets** on a production service. Enter a public
name and a private value, then choose **Save secret**. Names use letters,
digits and underscores, start with a letter or underscore and have at most
128 characters. Values are nonempty and limited to 16,384 UTF-16 code units.
Paste a multiline value directly into **Secret value**. The form preserves
line breaks, including a final newline, and keeps the value hidden. Choose
**Clear** to discard the paste. An oversized paste is rejected in full.
Use **Update** and **Save new version** to replace a value. A concurrent
edit requires reviewing the latest version before trying again. If the
reply is lost, reopen the dialog to inspect the saved version.

**Check** confirms that the server can authenticate and recover the selected
version for this service. It never shows the value or contacts a provider.
The only consumer in Story 13 is this service-specific verifier. No workload
or client credential has access. Classification, explicit operation bindings
and delivery belong to #47. Rotation, revocation and recovery belong to #48.

## Access and storage

The console route accepts an authenticated WorkOS session, rejects bearer
credentials and uses the existing management origin policy. GET returns the
production environment ID and names, IDs and current versions. POST accepts
only create, update or verify. It has no response body. A password input is
cleared on submission. Values stay out of query strings, query caches,
deployment requests, service credentials and ordinary views.

Apply the additive `service_secrets` migration. No import, re-encryption
or backfill is needed. The server takes the shared project lifecycle lock,
locks the current active owner and checks the service membership and creator.
Each secret has a stable ID in `ServiceSecrets` and one immutable
`ServiceSecretVersions` row per accepted value. Replacement checks the
current version and authenticates it before advancing. Stale, foreign,
unreadable or copied versions grant no access. Retirement blocks access.
[Disposable initialization](disposable-targets.md) checks ownership and both
parents, counts one credential per secret and removes all its versions.

The same transaction writes `SecretAccessEvents` for successful lists,
creates, updates and verifier reads. A failed audit prevents a committed
change or release of a value. Events retain the actor, operation, time and
scope, plus the secret and key versions where applicable. They survive
disposable cleanup. Protect them against mutation and retain them for the
catalog's 365-day security audit period.

## Key custody

Supply the existing 32-byte hex `ENV_ENCRYPTION_KEY` through protected
server credential delivery. Keep the root and its recovery copy under
separate access controls outside PostgreSQL, application images, ordinary
backups, logs and workload credentials. Disable request body capture on the
console path. The existing import and worker key and dispatch fingerprint
must remain stable. Version 1 derives a separate AES-256-GCM key with
HKDF-SHA-256. Each version gets a fresh 12-byte nonce and a full 16-byte
tag. Authenticated data includes the verifier purpose, owner, project,
service, production environment, secret ID, name, version and key version.
The separate project-wide `EnvVars` path has no access to these rows.

Verify real custody, restore controls and execution isolation separately
before activation. The loopback tests use disposable credentials only.
Run `npm run test:console` from the root. After building the database and
API SDK, set `AUTH_TEST_DATABASE_URL` to disposable loopback PostgreSQL and
run `npm run test:auth --workspace web -- tests/scoped-secrets.test.ts`.
