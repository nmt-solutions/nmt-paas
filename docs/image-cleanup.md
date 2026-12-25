# Registry image cleanup

## Approved acceptance boundaries for Story 63

- Chromium drives the authenticated console from release through operator preview, removal and reload. Check the remaining service response and actual loopback registry contents. This cannot establish hosted identity, VM isolation or real GHCR access.
- The management API and PostgreSQL exercise current ownership, signed publication, repeated digests, task pins, concurrent requests, byte retention and restart recovery. They cannot establish the browser experience or the deployed registry permissions.
- The private execution broker and registry adapters exercise scoped delivery, content validation and deletion of an exact version, including ambiguous replies. A disposable OCI Distribution server and a local GitHub Packages API fixture cannot approve P14 or activate production.

## Operator workflow

**Image cleanup** in **Admin** lists service images published through the
operator's enrolled nodes. Use **Refresh** before making a decision. Open
**Image details** to check the complete digest and measured archive size.
The size is a storage accounting input. Repeated digests share one charge per
account, so removing a single service's copy may leave usage unchanged.

- **Remove image** is available for unreferenced images. Verify your identity
  when prompted. The server checks the reviewed publications, current ownership,
  signatures and references again before removal. A changed selection requires
  another review.
- **Check removal** reads the original version's status after an interruption.
  It cannot issue a delete. Usage stays charged until the active digest is
  absent and the exact version appears in deleted inventory. A missing package,
  a timeout or a lost permission alone proves nothing.
- **Retry removal** requires a fresh operator action after a failed lookup or
  a confirmed remaining version. If the recorded version, ownership or signed
  evidence no longer agrees, leave the image in place for investigation.
- **Removed** survives a restart. It means the registry version was removed.
  It makes no claim about physical space reclaimed or the provider's own
  retention period. No blob, package, host cache or tag is pruned.

## Management boundaries

Keep public workloads, P14, real publication and cleanup disabled. Cleanup
requires both release activation and the explicit application setting in
`src/config/image-cleanup.json` under the web app. Credentials cannot enable it.
Before any future rollout, all writers must understand the reservation and
cleanup fields in the existing release JSON. No SQL migration is needed.

The [publisher](image-publication.md) reserves a digest and measured bytes
under the project and account locks before uploading. A second publication
of the same digest cannot race a pending removal. The private execution
bridge calls `imageBroker` with an issued start command, the authenticated
node's public key and a repository-scoped pull credential supplier. Derive the key
from the authenticated tunnel and keep it separate from the request body.
The broker checks the assigned node, pending execution, lease,
release and signed build before reading, verifies the manifest and each blob
by digest, then checks the execution again before returning content. Keep both
signing keys and all registry credentials out of workers, nodes and guests.

Only the management cleanup adapter uses `REGISTRY_CLEANUP_TOKEN`. It resolves
an untagged digest to one numeric version of the expected private package via
the [GitHub Packages version API](https://docs.github.com/en/rest/packages/packages#delete-package-version-for-an-organization).
The operator cannot supply a repository, digest, provider URL or version ID.
The server commits the version and an attempt ID across matching publications
before deletion. Publication, release selection, task pinning and cleanup all
respect the same project lock and durable record. A fresh publication can reuse
a digest after confirmed removal without reviving the old selection.

Runtime history and rollback records remain protected while retained. Current
job releases, pins awaiting a run, nonterminal runs (including compatibility
holds), unfinished attempts and pending customer hooks keep their images.
Unresolved uploads, inconsistent evidence and missing ownership fail closed.

## Disposable verification

Use the console test prerequisites, including Chromium, and an isolated local
PostgreSQL instance with `AUTH_TEST_DATABASE_URL` supplied privately. The browser
fixture uses PGlite, synthetic identities and a simulated guest. The separate
database tests exercise PostgreSQL locking. No provider credentials are needed.

From the repository root, build the shared packages. Download the
[pinned registry source](https://github.com/vojtechmares/registry/tree/d70f2ca59cb79dfb691319573b2adba6d73ae9d9/packages/registry-core)
to a new temporary file. Preparation verifies its SHA-256 before extracting
only the registry and OCI packages and bundling them under `.next`.

```powershell
npm run build -w @nmt/jobs -w @repo/api-sdk -w @repo/database -w @repo/redis -w @repo/queues
Set-Location apps/web
$archive = New-TemporaryFile
try {
  Invoke-WebRequest -Uri 'https://codeload.github.com/vojtechmares/registry/tar.gz/d70f2ca59cb79dfb691319573b2adba6d73ae9d9' -OutFile $archive.FullName
  node test/prepare-registry.mjs $archive.FullName
} finally {
  Remove-Item -LiteralPath $archive.FullName
}
npx --no-install playwright test test/console/image-cleanup.spec.ts --workers=1 --output=.next/registry-results
node tests/run-auth-workflows.mjs tests/image-cleanup.test.ts
node --import ./tests/server-only.mjs --import tsx --test tests/registry-cleaner.test.ts tests/image-publication.test.ts
```

The test starts an authenticated Distribution server on an ephemeral loopback
port with a fresh in-memory store. The local package fixture translates a
version deletion into a manifest deletion there. The browser journey checks
the resulting manifest responses and the running service independently. A
lost reply and delayed inventory test reconciliation after restarting the
console. The store is discarded with the fixture.
