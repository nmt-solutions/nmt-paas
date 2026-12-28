# Build and serve a production commit

## Approved acceptance boundaries

- Chromium drives Source, Hardware and Release through the authenticated console. Check the selected commit, persistent progress, build log, image digest and the response of an independent loopback service before and after a failed build. This cannot establish real VM or provider behavior.
- Authenticated project operations and persistent reservations check ownership, stale selection, concurrent replay, capacity and recovery. These checks cannot establish the browser experience.
- The signed execution SDK and native node contract check the exact source, publisher, immutable image, service port, separate guest identities, bounded output, lease and cleanup. Signed fixture evidence cannot establish machine isolation.
- The private source broker checks the independent signing identity and selected repository and commit. Loopback acceptance cannot establish real GitHub or registry access.
- The guest adapter checks bounded OCI export and rejection at the actual byte boundary. Only the separate approved Linux host can establish rootless process sandboxing, exact multi-file scratch enforcement, independent egress control and complete guest cleanup.

The [production console](production-release.md) accepts manual releases and signed pushes. Each build and service still needs an eligible size and a reviewed node to run. Issues #52 through #55 retain their separate dependencies and real acceptance. #57 covers broker custody, scanning and publication acceptance. #58 covers warning and force behavior.

## Owner workflow

Save the production repository and branch in **Source** and choose a size under **Hardware**. The release dialog shows the full selected commit. **Build and run** requests that specific selection. See [Apply a production release](apply-releases.md) for warnings, force, job images and the owner CLI. [Automatic releases](automatic-releases.md) follow verified pushes. Save Source again to refresh a changed branch head if a push was missed. A replay of the same owner and request ID retains its original meaning. Credentials, log text, image names, build profiles and runtime options are absent from the customer request.

A release can wait for account or node capacity for up to 900 seconds. **Build log** shows bounded platform events from the durable request and signed observations, including cleanup and the verified digest. It never renders raw repository output. The display expires after the plan's log retention period. The private cleanup proof and immutable identities remain with the reservation.

When a version is running, **Build only** leaves its VM alone on success and failure. That intent survives a concurrent stop. **Build and replace** follows [production replacement](production-replacement.md) and can switch only from the reviewed version after readiness succeeds.

**Recovery required** retains hardware. Check that exact build or service again or request an exact stop. A timeout, lease expiry, stale reply or operator revocation cannot certify absence. Operator recovery follows [execution recovery](execution-recovery.md). A diagnostic cannot start or control a release. Initialization and retirement continue to use the same ledger.

## Admission and coordination

Deploy the `20261223112630_source_releases` migration, database package, SDK, native manager and console together. The new nullable release field on ResourceStarts stores the immutable selection, independently verified installation, limits and release identity. Its reserved state is a durable dispatch intent. The coordinator rechecks the owner, repository, branch, commit, current installation, size, quota and fresh signed node evidence before handing off. It commits the issued hold before sending a grant.

The build holds its full plan duration and the application holds elapsed time plus its renewable lease against available milli-CU-ms. The application has a hard stop before the next UTC grant boundary. [App cleanup](app-resizing.md) records signed running time at the guest's allocated size. A release creates no additional grant or customer fee. Account-wide live metering, suspension and resumption remain separate later stories.

Only a matching publisher signature and authenticated node cleanup can queue a new service reservation in the cleanup transaction. The application gets a different execution, credential, volume, generation sequence and VM. It starts by the exact SHA-256 manifest digest. **Running** requires a fresh ready observation for that digest. No domain, external ingress, user secret or cross-service connection is activated by this workflow.

## Private handoff contract

Admission requires [public workloads](../apps/web/src/config/activation.json) and [source releases](../apps/web/src/config/releases.json) to be enabled, distinct approved raw Ed25519 keys for source and publication in lowercase hex, and acceptance of P02, P03, P04, P05, P06, P07, P13, P14 and P15. Node approval separately requires these gates, the exact profile, reviewed runtime bundle and `releaseBrokerDigest` in the root-owned execution review. The digest pins the local broker executable. Connection settings confer no approval.

Management signs requests with a dedicated Ed25519 `RELEASE_BROKER_SIGNING_KEY` (base64 PKCS#8 DER). Production uses the [source broker's Cloudflare connection](source-broker.md). A local test installation can instead supply `RELEASE_BROKER_URL` for a private loopback listener. Setting both destinations is an error.

The broker authenticates HEAD challenges and signed POST requests at `/releases/context`. It receives the owner, project, environment, service, release, installation ID, saved root directory and commands, and a fresh challenge. It independently authorizes the installation and fetches the exact selected commit. A duplicate handoff must be idempotent and abandoned contexts must expire. No provider token goes to a workload node or customer guest.

The response contains only a base64url Ed25519 signature over `nmt-build-context-v1\n` followed by the exact UTF-8 JSON request. A successful context response confers no publication authority. Only the independent publisher can sign the compact UTF-8 JSON array below after checking and publishing the sealed output.

```text
["nmt-publication-v1",ownerId,projectId,environmentId,serviceId,releaseId,repoId,commit,sourceDigest,executionId,generation,image,bytes,unpacked]
```

The source digest identifies the saved source and hardware selection. The image is the immutable `sha256:` manifest digest. The publisher verifies actual archive and unpacked bytes against both plan limits. Management verifies the publisher signature separately from the exact signed node report. A changed scope, mutable image, excessive size or unknown outcome cannot start a service.

## Guest and cleanup

The Linux manager connects only to `/run/nmt/release-broker.sock`, checks peer credentials and hashes the peer executable. Each call sends one JSON line with `action` and the entire execution `scope`. The broker must echo both exactly within five seconds and 8 KiB. See [source custody and image publication](image-publication.md) for the management implementation. The [build bridge](build-bridge.md) has a separate rehearsal. The production provisioner and guest lifecycle still need independent approval.

- `prepare` returns `prepared` for a dedicated execution filesystem with immutable `guest` root, read-only build `context` and exact writable `data` quota. The broker must validate the reviewed root, enforce the independent network policy and arm an independent lease cutoff. It attests the exact quota, deadline, selection and either the offline rootless builder with process sandboxing or the private service image digest.
- The manager retains the Kata sandbox, private namespaces and hard unit limits. Only the builder has UID/GID map helpers. Its UID 1000 entry point `/nmt/build` runs rootless BuildKit 0.34.2 without networking, using the overlayfs snapshotter and process sandbox. Offline dependencies must already be available in approved inputs. Cache, temporary files and output share the scratch quota. The OCI stream is capped before writing each excess byte. Only a successful solve with a complete export can rename the file to `/scratch/export.oci`. The collector must seal and independently verify it. The runtime uses `/nmt/entry` with the [app port](independent-apps.md) selected in Source. [Routing settings](../apps/web/src/config/domains.json) default to 3000 for frontends and 8080 for backends. The service reservation pins the port for every signed command, including renewal and cleanup. Builds receive no service port.
- `observe` returns `observed` with matching limits, identity and stage. The broker must check guest identity, effective isolation and readiness independently of repository output. A completed build returns the publisher receipt. Renewal requires a live bounded unit and a successful adjustment of its independent systemd runtime cutoff. The hard build or UTC deadline still applies.
- `detach` and `absent` must prove the exact attachments are gone. The manager also verifies physical absence, journals completion and retains proof for retries. Lost evidence keeps the reservation in recovery.

## Verification still required

Run `npm run test:node` and, from `apps/web`, `npx playwright test test/console/source-releases.spec.ts --workers=1` for the signed SDK and isolated owner journey. The loopback response is read from the fixture artifact assigned to the active fixture guest. It cannot prove a real BuildKit solve, VM, network attachment or registry operation.

Before activation, supply the reviewed broker services and guest images, run native Go tests on an approved machine and repeat real Linux acceptance. Verify process and PID limits, usable storage, exact aggregate scratch enforcement including many files, offline build inputs, ingress and egress isolation, sealed publication, readiness by digest, lease renewal and cutoff, cancellation and complete teardown. The earlier BuildKit experiment exceeded the intended scratch quota. No new host evidence or approvals are recorded here.
