# Production service secrets

## Approved acceptance boundaries

- The [console browser journey](console-status-and-logs.md) is primary.
  A synthetic owner saves and edits public frontend configuration and
  private bindings, reloads, checks access and sees denials for a sibling
  service and after losing ownership. Check desktop and phone layouts,
  masked entry, exact private multiline paste and rejection of pastes that
  would be truncated or joined in a single-line field. Disable traces,
  screenshots and video. This cannot establish encryption, lock ordering
  or disposal.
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

### Rotation and recovery (Story 15)

- The primary browser journey opens the actions menu on desktop and phone,
  rotates a key, tries a stale check, revokes access from a stale restore
  and reloads the consumer and recovery status. It cannot establish
  independent custody or termination of a running workload.
- The authenticated secrets API checks scope, stale commands, safe replies
  and denial after revocation. It cannot prove concurrency or recovery.
- Disposable PostgreSQL and the one-use delivery adapter exercise competing
  changes, audit failure, interrupted operations and revocation from a
  stale restore with no decryption key. They cannot establish live
  provider behavior.
- The custody and artifact adapters use separately held synthetic keys and
  identified disposable resources to check recovery, failed cleanup and
  preservation of unrelated copies. They cannot prove external erasure.
- The authenticated initialization workflow must reject an incomplete
  inventory after an application restore, before any host work or removal.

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

Use the **More actions** menu for access changes, key rotation and
revocation. **Access** creates a new version with the same value and a
different consumer. **Update** replaces the value and keeps its binding. A concurrent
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

### Rotate or revoke

- **Rotate key** encrypts the same value with a fresh key generation.
  Confirm the change and check the new version. Its saved consumer stays
  the same. Older checks and delayed handoffs lose access. There are no
  admitted workloads to restart or release for these service definitions.
- For a leaked credential, replace or revoke it at its issuer. Rotating
  the encryption key alone leaves a disclosed value usable elsewhere.
  Use **Update** to save a replacement while retaining the binding.
- **Revoke** ends access permanently for this secret, including owner
  verification and recovery. It removes the independent recovery copy
  and leaves an enduring revocation record. This works even if the
  current envelope is damaged or the decryption key is unavailable.
  After a stale restore, review the backup version and affected consumer
  in the confirmation. You can revoke it without restoring the value.
  A form opened before the rotation cannot revoke the new version.
  Use a new name for a replacement after revocation. No operation
  recalls values a recipient already copied.

## Access and storage

Apply the additive `service_secrets`, `service_configuration` and
`secret_revocation` migrations and provision independent custody below. The
server takes the shared project lifecycle lock, locks the active owner
and checks membership, creator, kind and production environment before
each operation. The project row lock serializes claims across the private
and public namespaces. The separate `FrontendConfiguration` table stores
public values. Each secret has a stable ID in `ServiceSecrets` and one
distinct `ServiceSecretVersions` row per accepted version. Recovery may
repair only the current authenticated copy. Retirement
blocks access. [Disposable initialization](disposable-targets.md) checks
both parents, removes public rows, counts each secret once and removes
all its versions. The independent store must match every scoped secret,
service and version before it retires the corresponding recovery copies.
Initialization checks for unlisted active backups even when the restored
project has no secrets. An outage or mismatch stops cleanup. Reconcile
any missing records before retrying the approved operation.
If the application commit then fails, retry the same approved cleanup.

The HTTP route requires an authenticated management session and rejects
bearer credentials. GET returns service kind, production environment ID,
public configuration and private metadata. POST uses a strict command
schema and an empty response. Private inputs bypass query and mutation
caches. Both replies prohibit caching.

A check compares the requested purpose with the current stored binding
and the service kind. A mismatched owner, scope, version or purpose cannot
obtain material. A committed `SecretAccessEvents` ID identifies the
operation. A server-selected receiver may take the exact version once
during that check. Taking it rechecks the current owner, service, purpose,
version and independent authority after the audit commits. The scope clears
the buffer and invalidates the
redacted handle on completion, failure or cancellation. A receiver
deliberately copying its input can still disclose it. JavaScript cannot
guarantee erasure of strings in request parsing or external libraries.

Lists, private writes, rotations, revocations, recovery and checks require a
transactional audit. A failed audit prevents application commit and release.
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

Supply an independent 32-byte hex `SERVICE_SECRET_KEY` through the same
protected delivery process. Rotated versions use this second root with
HKDF-SHA-256 scoped to the secret ID and key generation. Changing access
or replacing the value preserves the key generation. An owner rotates the
individual encryption key. Root replacement after root compromise requires
a separate operator migration and replacement of affected credentials.
Never replace the dispatch key as part of this procedure.

### Independent custody and recovery

1. Apply [secret-custody.sql](../packages/database/database/secret-custody.sql)
   to a separate, access-controlled PostgreSQL database. Supply its
   `SECRET_AUTHORITY_DATABASE_URL` only to the console and the trusted
   maintenance process. Keep it outside the application restore domain.
   Protect the latest state independently, including revocations, and
   fence old application writers before restoring. Never restore both
   databases to the same stale point. Neither database stores root keys.
2. Each new private secret registers its current encrypted envelope and
   authority together. For a pre-existing installation, stop writers
   before cutover and enroll only independently verified current records
   from the original primary. Match owner, project, service, production
   environment, ID, name, current version, key version, binding and
   ciphertext. Use the matching write event ID as `operationId`. Do not
   bootstrap from a restore. Unknown authority fails closed. Public
   configuration stays separate during custody outages.
3. A private change writes its application audit, then conditionally
   advances the independent record before the application commit.
   Only matching active copies can release a value. A lost reply or
   interrupted commit can leave the independent copy ahead. **Recovery
   required** indicates that the saved version or envelope differs.
   **Backup unavailable** blocks private use until current authority can
   be established. A revocation in either store denies use.
4. Restore application data including the stable secret identities, then
   supply the separately held keys. In **Secrets**, review the affected
   consumer and choose **Recover**. Only the latest active backup can
   repair a missing, corrupt or older version. The server authenticates
   it in the original context before saving. Reload, check **Recovered**
   and use **Check**. Never roll authority back to fix a key error.
   An interrupted first create with no surviving local identity needs
   operator reconciliation. The console cannot reconstruct a missing
   project, service or secret identity from a submission.

### Identified exposure cleanup

After revocation or replacement, a trusted operator can remove individual
quarantined files using the server-only `removeExposedArtifact` adapter.
Use an exclusive private directory with no concurrent writers or name
reuse. After retention review, register the canonical directory, immutable
file UUID, SHA-256 digest, secret ID and exposed version in
`ApprovedSecretExposures`. The filename must be exactly the UUID. Restrict
registration to the approving role. The cleanup role may read approvals
and update only their start and removal timestamps.

Supply the owned target, owner, environment, secret ID, retired version,
file UUID and directory. Both stores must agree the version has retired.
The adapter records the attempt before checking the regular file and
its digest. Retry the same approval after interruption. Absence completes
the receipt and a completed approval cannot delete a replacement.
There is no console path input, directory sweep or automatic deletion
of history, logs, images or external provider data. Real registry
and object-store cleanup need their own verified adapters.

Verify real custody, restore controls and execution isolation separately
before activation. The loopback tests use disposable credentials only.
Run `npm run test:console` from the root. After building the database and
API SDK, set `AUTH_TEST_DATABASE_URL` to disposable loopback PostgreSQL
with permission to create and drop an isolated custody database and
run `npm run test:auth --workspace web -- tests/scoped-secrets.test.ts`.
