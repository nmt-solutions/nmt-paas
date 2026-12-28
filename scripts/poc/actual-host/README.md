# Actual-host POC diagnostics

These are **run-specific, agent-operated diagnostics** for the actual host supplied
on 2026-11-16. The [assessment](../../../docs/poc/actual-host-poc-results-2026-11-16.md)
is authoritative for acceptance. A collector can exit zero while a nested case
fails; read its JSON and the assessment instead of treating exit status as PASS.

## December review

The [current checklist](../../../docs/specs/story-1-agent-validation.md) assigns
checks to the features that need them. The November assessment and its generators
describe that original run. Preserve the raw results when reviewing new evidence.

- Run `py scripts/poc/actual-host/verify_review.py -v` from the checkout for a
  read-only audit of the original evidence, recovery results, ticket dependencies
  and scratch calculation. It does not contact a host or provider.
- `postgres_placement.py <postgresql-18.6-bin-directory>` compares two fresh
  databases in a temporary cluster in single-user mode. It never starts a
  listener or uses an existing database. It tests the default tablespace for
  heap, index and TOAST placement. It cannot establish usable volume capacity.
- For a **fresh** build run, stage `scratch_quota.py` beside `runtime_helpers.py`
  in the verified NMT root, readable by the builder. The helper creates an
  ext4 project on a new image, checks that the builder can allocate the
  requested bytes and requires a quota denial on the next block. BuildKit
  receives only the `data/` directory. The registry test uses the same path.
  Preserve earlier scratch images. The November setup must not be rerun in
  place. Collect quota readback, guest behavior and cleanup evidence separately.

## Execution boundary

Remote diagnostics use the marked directory
`/var/lib/nmt-poc/20261116-actual-host`, dedicated containerd socket
`/run/nmt-poc-20261116/containerd.sock`, namespace `nmt-poc-20261116`, and
`nmt-poc-*` fixture identities. They require the authorized SSH/sudo handoff.
The endpoint, pinned host key and credential paths are private management state.
Do not add them to this directory, commands in documentation or issue comments.

The agent uploads one diagnostic with a private Paramiko runner, executes it
through sudo with the SSH password supplied on stdin, collects redacted evidence,
and removes the upload. Secrets are read inside management-side processes from
secure-form files. Never place keys/passwords in argv, evidence or guest images.
No user is expected to execute these commands manually.

**Do not run this directory as a batch or unattended installer.** Setup and data
initialization scripts are not idempotent. Many use exact single-run fixture IDs,
and later scripts depend on earlier owned mount/data state. Before a rerun,
inspect the selected script, current reservations and exact ownership markers;
use fresh execution IDs and avoid recreating/formatting existing data implicitly.
The supplied physical host, existing NTFS disk and unrelated services are outside
the destructive test scope. Only the created disposable VMs/disks may be reset.

## Test groups and ordering

| Group                 | Scripts / role                                                                                                                                                                                                                                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Preparation           | `prepare_poc.py`, `install_stack.py`, `start_runtime.py`, `pull_test_images.py`; verify pinned downloads and inventory before installation.                                                                                                                                                                                        |
| Runtime controls      | `inspect_guest.py`, `probe_cgroups.py`, `configure_limits.py`, `probe_spec.py`, `resource_tests.py`, `fix_and_retest_limits.py`; expose initial failures and corrected measurements.                                                                                                                                               |
| PID alternatives      | `pid_launcher_test.py`, `nonroot_pid_limit_test.py`; native PID failure and a separately scoped non-root candidate, not an accepted universal fix.                                                                                                                                                                                 |
| Build                 | `probe_buildkit.py`, `buildkit_filecap_test.py`, `diagnose_guest_privileges.py`, `build_packages.py`, `build_cancellation_test.py`; trusted guest bootstrap, actual rootless solve, runnable OCI output and fencing.                                                                                                               |
| Network and resources | `network_tests.py`, `io_and_log_tests.py`, `workload_overhead_samples.py`; owned networks/firewalls and bounded pressure.                                                                                                                                                                                                          |
| IPv6 diagnosis        | `network_retest_preflight.py`, `network_ipv6_retest.py`; fresh fixture identities, preserved failing baseline/minimal probes, readiness guard, full dual-stack positive/negative regression and verified cleanup.                                                                                                                  |
| PostgreSQL            | `postgres_setup.py`, `postgres_sql_tests.py`, `postgres_storage_tests.py`, `postgres_pressure_guard.py`, `post_pressure_recovery.py`; dedicated encrypted filesystems, SQL/quota failure and WAL guard/recovery.                                                                                                                   |
| Backup/PITR           | `postgres_recovery_tests.py`, `pitr_after_b.py`, `pitr_commit_archive_fix.py`; real base backup, WAL, encrypted restore, failed attempts and final corrections.                                                                                                                                                                    |
| Lifecycle/fencing     | `runtime_helpers.py`, `postgres_lifecycle_tests.py`, `postgres_gateway_test.py`, `termination_tests.py`, `vmm_reset_test.py`, `node_lease_partition_test.py`; verified owned process termination before reuse.                                                                                                                     |
| Images/secrets        | `secret_and_archive_tests.py`, `local_registry_test.py`; real OCI/cache scans and isolated local transport, not GHCR/R2 credentials.                                                                                                                                                                                               |
| WorkOS                | `workos_provider_test.py` runs on the Windows management client; private settings/state/key files remain outside the repo. It awaits a real verification code and does not bypass email verification.                                                                                                                              |
| WorkOS sessions       | `workos_session_test.py` reuses the recovered WorkOS key for the documented password/code API flow, JWT validation, refresh and own-session revocation. Provider-issued code comes through the authorized custom-delivery API; real inbox/UI proof remains open.                                                                   |
| R2                    | `r2_provider_test.py`, `r2_bucket_separation_test.py` run on the management client: real bounded object/multipart/encryption checks and two disposable private buckets with scoped denials. Credentials are read from private secure-file references; owned objects/uploads/buckets are removed.                                   |
| GHCR                  | `ghcr_provider_test.py` uses the one user-selected management PAT. `--preflight-only` validates its package scopes and the synthetic OCI archive. Publication stays gated until owned-package deletion is authorized; the protocol path is not yet exercised.                                                                      |
| MAAS lab              | `maas_lab_host_setup.py`, `maas_lab_retry_boot.py`, `maas_controller_install.py`, `maas_lab_install.py`, `maas_controller_resume.py`, `maas_lab_resume.py`; isolated controller only. Initial VMM/guest-memory failures are preserved.                                                                                             |
| MAAS API/target       | `maas_lab_api_setup.py`, `maas_virtual_bmc.py`, `maas_lab_target_setup.py`, `maas_lab_network_guard.py`, `maas_lab_progress.py`, `maas_target_diagnose.py`, `maas_target_boot_priority.py`, `maas_target_legacy_nic.py`, `maas_lab_deploy.py`, `maas_wait_deployment.py`; one exact disposable target, private API and actual PXE. |
| Audit/report          | `owned_resource_audit.py`, `capacity_report.py`, `assessment_report.py`, `metadata_contract_fixtures.py`; report generators and explicitly controlled metadata fixtures do not execute or substitute for host/provider tests.                                                                                                      |

`runtime_helpers.py` is staged into the marked remote root before scripts import
it. `maas_lab_api_setup.py` stages the private-key-reading API helper into the
lab directory. Controller installation/resume scripts stage themselves when run
on the supplied host and assert the disposable VM's exact identity before any
controller installation inside it. `maas_virtual_bmc.py` exposes only one
allowlisted VM; it never accepts arbitrary machine paths or systemd unit names.

## Local verification

Management tools were used from an isolated Python environment. Dependencies are
pinned in [requirements-management.txt](requirements-management.txt). Host Python
is Ubuntu's Python 3.14; cloud-controller Python/packages belong to its separate
Ubuntu 24.04 VM. Workload Node/PostgreSQL/runtime versions are pinned separately
in the catalog and evidence, not inferred from this requirements file.

```powershell
python -m ruff check scripts/poc/actual-host
python -m ruff format --check scripts/poc/actual-host
npx prettier --check docs/poc/actual-host-poc-results-2026-11-16.md "docs/poc/evidence/2026-11-16-actual-host/*.json" scripts/poc/actual-host/README.md
npm run lint
npm run check-types
```

Additional diagnostics capture the final MAAS erase/permission failures,
quarantine, credential revocation, cloud-init regression and owned-resource drain.
`local_s3_contract_fixture.py` is a management-side Moto SDK interception fixture,
not a real R2 endpoint. `evidence_audit.py` checks received credentials are absent
from staged text and writes a SHA-256 evidence manifest without printing secrets.

R2 diagnostics require `--private-directory` pointing to the private management
settings and secure-file reference registry. Configuration checks use GET only;
Cloudflare's `Workers R2 Storage Read` permission suffices for those checks.
The bucket-separation diagnostic additionally needs S3 create/delete authority
for its two unique disposable buckets. It never changes the supplied bucket's
settings or unrelated data. No Workers execution/deployment or Basin API is used.

GHCR diagnostics also read secure references from `--private-directory` and use
the known synthetic build output supplied via `--archive`. The single management
PAT must support `write:packages` and `delete:packages`; write includes reads.
The observed token currently lacks `delete:packages`, so only preflight ran.
The user explicitly deferred GHCR on 2026-11-17; do not run further GHCR checks
or request scope changes until they resume it.
Editing that same token's scopes is sufficient; no replacement value is needed.
The probe deletes only a randomly named package already verified absent, and
does not create cloud fixtures. Publication/pull/negative checks, actual guest
import, test-access revocation and publisher/GC authority separation remain
unaccepted. Never revoke this shared management PAT to simulate a disposable
credential. A requested read-only registry bearer is not assumed scoped until
the real permission checks run.

`github_app_provider_test.py --use-existing-pat` reuses the saved management PAT
for repository/branch/commit reads and a bounded pinned source download. This
path passed against real GitHub; it does not prove App JWT authentication.
The mode without that flag requires an App signing key for actual App-specific
checks and revokes only its newly created installation tokens. That App mode
remains unexecuted. Extra App-key forms were stopped; root `AGENTS.md` requires
reusing existing provider keys across compatible checks before requesting more.
Shared credentials are retained. PEM fixtures remain explicitly offline tests.

The WorkOS session POC uses a unique reserved `.test` identity and the existing
API key via `--private-directory`; it does not administratively mark the email
verified. Server-side verification-code retrieval proves protocol behavior,
not delivery to an inbox. Final signed JWTs are checked against the selected
client's exact OIDC issuer and JWKS. Original failed assumptions/cleaned attempts
remain in their dated JSON files. Run the password mode by default; the initial
Magic Auth attempt was not allowed. Shared keys are retained and only owned
test identities/sessions are deleted/revoked.

`network_ipv6_retest.py --wait-for-ipv6-ready` is the passing full matrix.
Without that flag it preserves the original premature-client failure;
`--probe-only` narrows it to the allowed connection, and
`--guest-wait-seconds=4` is the historical wait-only diagnostic. Final guard runs
use zero added fixed client delay. The unchanged server-fixture setup wait
precedes client boot and does not make the client's assigned address ready.
The platform-owned guard reads kernel address flags with a bounded deadline;
it leaves guest DAD and firewall enforcement intact. This must become trusted
node/guest startup behavior, without customer repository/task configuration.

Before a retest, verify available RAM and absence of VMMs with the preflight.
The diagnostic refuses existing generated network identities, starts only the
owned runtime unit, fences exact guest IDs and removes its own namespaces,
links/tables and runtime. It leaves unknown old netns references untouched.
The passing full matrix additionally verifies each server's own IPv4/IPv6
listener, distinct guest boot IDs and missing-address deadline rejection.

The retained `maas-lab/QUARANTINED_TARGET` marker is a deliberate safety gate.
Do not clear it or reuse `dxhy4x` because MAAS displays Ready. The observed erase
did not remove the canary. The runtime and MAAS lab are stopped; encrypted data,
private management keys and offline failure fixtures remain for agent follow-up.
Unknown stale netns references were retained pending ownership investigation.

Prettier has no Python parser here; Ruff formats/checks the Python diagnostics.
The root lint/type checks cover existing JS/TS workspaces, not these Python files.
Compilation/style checks supplement the actual recorded host tests. Repeating
all destructive/long-running POCs solely after formatting is inappropriate.

## Native PID diagnostic and candidate

`native_pid_retest.py` preserves the one-VM OCI `pids.limit=128` reproduction.
It uses a fresh container/rootfs identity, fences the guest, unmounts its image
and stops the owned runtime. It refuses an active compiler or pre-existing VMMs.
The optional `--trusted-guest-guard` records the rejected direct-write workaround;
it does not grant extra guest capabilities or disable the namespace boundary.

`native_pid_build_preflight.py` inventories the initially absent compiler tools.
`native_pid_build.py` builds an experimental runtime and agent from the pinned
4.3.1 commit with the two PID propagation corrections. The toolchain, source,
patch and binary hashes live under the owned candidate directory. Build packages
are installed through apt; its dependency updates are recorded in the build log.
Rust uses a separate directory and does not change the login PATH. The compiler
unit has 8 GiB RAM, no swap, six CPU equivalents, 512 tasks and a 40-minute limit.
`--resume` verifies the owned failed candidate and reuses completed steps/cache;
the initial failed build log is retained. Makefile-generated shim configuration
and agent version files are required before Cargo compilation.

`native_pid_build_status.py` reads bounded progress. After successful compilation,
`native_pid_candidate_prepare.py` copies the guest image and replaces the agent
only in that owned copy. It verifies the extracted agent hash, checks the copied
filesystem, detaches its exact loop device, and writes a separate configuration
and shim alias. Installed Kata files remain unchanged.

`native_pid_retest.py --candidate-runtime` selects that candidate explicitly.
`--mixed-users` exercises the same execution cgroup across root and UID 1000.
The probe checks PID exhaustion, CPU/RAM continuity, limit override and remount
denials. A candidate build or narrow PID PASS does not activate a runtime/catalog
revision or establish the full app/task/build/PostgreSQL acceptance matrix.

## Resend provider POC

`prepare_resend_tunnel.py --private-directory <private-directory>` downloads the
official Windows cloudflared asset, checks its provider-published SHA-256 and
records its version without installing a service. It creates no tunnel itself.

`resend_provider_test.py --private-directory <private-directory>` reuses the saved
`resend-api-key` and approved sender/recipient settings. It verifies the sender,
creates a temporary domain-scoped sending key and webhook, and sends only the
approved synthetic compatibility message plus Resend's test bounce fixture.
The temporary HTTPS callback needs no account token or DNS change. Its handler
verifies the raw Svix signature and timestamp before parsing, retains only this
run's own message events privately and deduplicates valid retries. The published
Svix signature vector is checked independently before provider work.

A separate loopback-only forwarding server drops an actual provider response to
test the ambiguous-outcome retry with the same idempotency key. It accepts no
arbitrary recipient/body or caller-supplied provider credential. A payload change
with that key must return 409. Real signed delivery/bounce events, signature
negatives, scoped-key denial and temporary-key revocation complete acceptance.
The POC deletes only its previously absent, uniquely identified webhook/key and
stops both local servers and its tunnel. The shared parent key stays usable.

Generated test keys and webhook secrets are stored through private references;
no additional human credential is needed for these role/revocation checks.
The JSON omits the recipient, message contents, raw signatures and secret values.
Provider delivery means receiving-server acceptance. Production outbox/UI logic
and a stable callback remain separate acceptance. No customer project is changed.

## GitHub signed repository webhook

`github_webhook_access_probe.py` reads repository/hook permissions using the saved
`github-management-pat`. `github_webhook_provider_test.py` reuses that PAT, creates
one unique temporary hook and invokes GitHub's push-test and redelivery APIs.
It uses the provider's existing latest push; no commit or branch is created.

The loopback receiver validates SHA-256 HMAC on raw bytes before parsing and
checks the repository ID. It deduplicates by delivery UUID and payload digest,
so changing an unsigned delivery header does not reprocess an identical payload.
Body/signature negatives and actual provider redelivery are checked. Only safe
delivery/ref/commit metadata enters public JSON; raw payloads and the generated
hook secret remain private. The official GitHub signature vector is checked first.

`temporary_poc_callback.py` reuses the verified Cloudflare client asset for one
owned ephemeral HTTPS process. The GitHub POC deletes only its uniquely identified
hook, verifies GET404, stops the tunnel/receiver and preserves the shared PAT.
This is repository-webhook feasibility; it does not prove GitHub App JWT or
installation authentication, production ingress/DNS, or automatic release UI.

`ingress_zone_access_probe.py` reuses the saved Cloudflare API token for the exact
approved sender-domain/account. It can read that zone and tunnels, but actual DNS
record access currently returns403. `ingress_domain_provider_test.py` is prepared
to create one absent disposable subdomain/TXT challenge and a named tunnel, prove
public ownership and verified HTTPS, then remove only its marked resources. The
recorded attempt stopped before creating anything. The user explicitly deferred
DNS/HTTPS on 2026-11-17. Do not run further probes, request permissions/keys or
mutate DNS/tunnels until an explicit resume. Both diagnostics call `dns_poc_gate.py`
before credential reads or network access; the provider matrix retains the flag.
General continuation excludes this deferred integration. Product domain authorization and auth-cookie/
origin acceptance are separate from this provider primitive.

Regenerate the planning and assessment JSON locally with `capacity_report.py`
and `assessment_report.py` only after reviewing the factual assessment literals.
These are human-readable report-generation code, not automatic PASS detectors.
The capacity calculation assumes the MAAS lab is drained and does not activate
any catalog profile. Keep raw corrections and final outcomes distinguishable.
