# Source custody and image publication

## Approved acceptance boundaries

- Chromium drives the signed release journey through the authenticated console.
  Check commit and retained provenance, a refused publication after reload,
  the independent response of the previous service and loss of ownership.
  This cannot establish real GitHub, GHCR or VM behavior.
- The private source and build adapters check installation and release scope,
  exact archive contents, hostile paths and links, temporary secret mounts,
  current custody and execution-specific cache isolation. These cannot establish
  a real guest boundary or provider permission.
- The sealed output and registry adapters inspect local OCI archives, compressed
  layers and actual cache files. Test canaries, malformed and excessive output,
  dependency and image findings, immutable digest confirmation and denial.
  Synthetic advisories and stores cannot establish real scanner coverage or GHCR.
- The SDK, reservation and node contracts check signed scope, replay, held
  capacity, cleanup and separate build and serving authority. Only the approved
  host can establish effective mounts, process isolation and physical erasure.

Customer publication and public workloads stay disabled. The
[private registry rehearsal](build-bridge.md) uses a disposable package.
No fixture changes P14, P15, the host gates or the Story 75 launch decision.

## What the owner sees

Open **Release** for the service. The selected commit can change between
attempts. **Provenance** shows the repository, branch and commit of the last
attempt, the measured archive digest when available, the safety outcome and
the confirmed image digest. A failed check cannot replace a running service.
Follow the short reason shown with the status. If a private input was copied,
remove the copy and rotate the affected secret before retrying. Build logs
contain platform events only. Existing log retention and cleanup rules apply.

## Private management contract

Use `releaseManager` in the trusted management process with a private, disposable
scratch root and separate pinned source and publisher signing identities. No
browser endpoint accepts a build grant, upload path, token, image or receipt.
The [signed release protocol](source-releases.md) and its activation gates
still apply. Management and the authenticated host bridge must keep the same
request on the same broker while it has a staged context.

1. Mount `releaseBrokerRouter` only on the private management listener.
   Supply the dedicated request verification key and run the broker's
   `context` effect for each verified one-use request. The broker
   rechecks the owner, service, installation, selection and reservation.
   Management mints a contents-read token for one repository and fetches the
   exact commit. It accepts only the expected GitHub download redirect and
   sends no authorization header on that hop.
2. Validate the entire source tar before extracting its selected subtree in a
   fresh workspace. Accept bounded gzip, USTAR and limited PAX metadata.
   Reject links, special entries, duplicate names, escapes and ambiguous paths.
   Limits are 64 MiB compressed, 256 MiB expanded and 100,000 entries.
   Scan dependencies before signing the response. Unclaimed staging expires
   after one minute.
3. Call `build` with the original execution grant. The database retains its
   fingerprint and the exact build-secret versions selected at admission.
   Management checks the lease and custody, commits a usage audit and checks
   again before handing off files. The bridge must mount only this build's
   context and temporary secret directory read-only for the guest builder,
   readable by its UID 1000. BuildKit presents the files at
   `/run/secrets/<name>` for install and build steps. The reserved
   `NMT_CANARY` is fresh per execution. The console and API reject that name
   for build access. Runtime values, provider credentials,
   signing keys and registry tokens stay outside the build.
4. Supply a reviewed, digest-pinned offline base with the required tools and
   dependencies. The trusted `solve` adapter must isolate scratch per execution,
   honor cancellation and the hard deadline, exclude writers, seal the complete
   `export.oci` and `cache` tree and remove guest mounts. No cache import or
   cross-execution reuse is allowed. The broker removes temporary files and
   clears secret buffers even on failure. Crash recovery still requires the
   independent lease cutoff and cleanup of abandoned private workspaces.
5. Check actual file sizes, OCI descriptors, manifest, config, layer hashes,
   uncompressed digests and cumulative expansion. Inspect every layer,
   including overwritten content, plus regular cache files and gzip blobs
   for the canary and exact input values. Image links are validated virtually.
   No image path is extracted on management. Unsupported output fails closed.
   Exact matching cannot detect every transformation a malicious build could
   apply to a value.
6. Scan the sealed archive. Both scans require offline Trivy at
   `/usr/local/bin/trivy` with a maintained advisory database under
   `/var/lib/nmt/trivy` and a process-local memory cache. Missing inventory,
   scanner failure or high or critical findings block publication.
   Keep scanner diagnostics private.
7. Recheck the grant, input versions and independent custody before uploading
   blobs, immediately before sending the manifest and before recording success.
   Obtain short-lived registry authority
   for the single management-derived repository. Upload measured blobs and
   publish the manifest by digest. Read it back and verify the digest before
   signing and storing a receipt. An uncertain result cannot authorize a
   service. An exact retry can recover a saved receipt without another build.
   The signed node reply must match that receipt and independently establish
   cleanup before a service can start.

The existing reservation JSON stores the selection, input references,
outcome and receipt. Older rows without evidence cannot authorize a new
publication. No new credential field or feature environment switch is needed.

## Isolated verification and outstanding acceptance

Run `npm run test:image-publication --workspace web` and `npm run test:node`
from the root. Run `npx playwright test test/console/source-releases.spec.ts
--workers=1` from `apps/web`. The disposable console uses its own keys,
database, scoped secret custody, generated tar files, sealed OCI bytes and
cache files. The build, provider transports, advisory reports and guest
lifecycle are synthetic. The management checks, release ledger and independent
loopback response run locally.

Before activation, review the private transport, authenticated host bridge,
scanner isolation and advisory freshness, crash cleanup, memory and scratch
limits at plan sizes and effective guest mounts. Repeat real source, rootless
build, cache and layer inspection, scanning and private GHCR publication and
pull by digest on approved infrastructure. The standalone GHCR check does
not establish end-to-end acceptance of a customer build.
