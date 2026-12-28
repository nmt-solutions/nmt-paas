"""Write the evidence assessment, not a replacement for executing the POCs."""

import datetime
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[3]
DESTINATION = ROOT / "docs/poc/evidence/2026-11-16-actual-host"
cases = [
    {
        "id": "P00",
        "status": "PASS",
        "issue": 29,
        "result": "Pinned SSH identity, credential-authenticated sudo, inventory and bounded owned test area verified; unrelated HDD/services preserved.",
        "evidence": ["../../actual-host-preflight-2026-11-16.md", "preparation.json"],
        "next": "Agent: finish owned-resource cleanup audit and retain private identity record outside the repo.",
    },
    {
        "id": "P01",
        "status": "PASS",
        "issue": 29,
        "result": "Real Kata/KVM boot and pinned bundle passed on Ubuntu 26.04.1 LTS x86_64 / host kernel 7.0.0-43-generic. User accepted the tested LTS host baseline, revision 2026-11-16.1; no other Ubuntu-version test is required.",
        "evidence": [
            "installation.json",
            "runtime-start.json",
            "test-images.json",
            "guest-inspection.json",
        ],
        "next": "P01 resolved using existing real boot evidence and the accepted baseline. Keep separate resource/profile failures gated; record and revalidate future OS/kernel/runtime updates.",
    },
    {
        "id": "P02",
        "status": "FAIL",
        "issue": 30,
        "result": "Independent CPU/RAM guests worked. Minimum profiles not accepted because native PID and usable storage checks failed; larger entries classified individually.",
        "evidence": [
            "resource-tests.json",
            "limits-retest.json",
            "capacity-matrix.json",
        ],
        "next": "Agent/runtime owner: fix containment/quota gates, then retest minimum app, PG and build profiles. Larger hardware is needed only for entries that cannot fit.",
    },
    {
        "id": "P03",
        "status": "FAIL",
        "issue": 30,
        "result": "Selected unpatched 4.3.1 still fails PID containment. Both source propagation drops were corrected in a separate hashed runtime/agent candidate: two fresh real VMs passed pids.max/peak 128, 121 launches and 29 EAGAIN denials, mixed actual UIDs 0/1000 and override/remount denials. CPU/RAM remained enforced. Full candidate feature/path/resource acceptance is pending; no activation.",
        "evidence": [
            "resource-tests.json",
            "limits-retest.json",
            "io-and-logs.json",
            "workload-overhead.json",
            "nonroot-pid-limit.json",
            "native-pid-baseline.json",
            "native-pid-guest-guard-attempt.json",
            "native-pid-assessment.json",
            "native-pid-control.json",
            "native-pid-build.json",
            "native-pid-candidate.json",
            "native-pid-candidate-pass-1.json",
            "native-pid-candidate-pass-2.json",
            "native-pid-candidate-audit.json",
            "native-pid-post-cleanup.json",
        ],
        "next": "Agent/runtime owner: validate candidate feature/build parity and all app/task/build/PG paths, repeat required resource/isolation/recovery acceptance, then pin a supported corrected runtime revision. No user BIOS change is needed; installed Kata artifacts are retained and no catalog capability activated. Small-sample overhead is not a production percentile guarantee.",
    },
    {
        "id": "P04",
        "status": "PASS",
        "issue": 30,
        "result": "IPv6 startup race reproduced in fresh Kata VMs and minimized. A bounded assigned-address readiness guard fixed it without changing guest DAD or firewall policy. Two full fresh-VM runs passed dual-stack service access, 8 network denials, 4 absent management paths, mount denial, distinct kernels and missing-address payload blocking. All new fixtures drained.",
        "evidence": [
            "network-ipv6-assessment.json",
            "network-ipv6-baseline.json",
            "network-ipv6-minimal.json",
            "network-ipv6-wait-probe.json",
            "network-ipv6-ready-probe.json",
            "network-ipv6-full-pass-1.json",
            "network-ipv6-full-pass-2.json",
            "network-ipv6-post-cleanup.json",
        ],
        "next": "Implement the measured readiness barrier in trusted node/guest startup before customer entrypoints. Keep production API option/identity authorization acceptance separate. P02/P03/P05/P07/P09 still prevent aggregate core acceptance; no catalog activation.",
    },
    {
        "id": "P05",
        "status": "FAIL",
        "issue": 31,
        "result": "Rootless BuildKit built and ran offline ordinary FE/BE/TS fixtures with process sandbox retained; cancellation fenced the VM. Exact 2GB scratch bound was not demonstrated (2189979648 available bytes).",
        "evidence": [
            "package-build.json",
            "build-cancellation.json",
            "guest-privilege-diagnosis.json",
            "buildkit-filecap-runtime-dir.json",
        ],
        "next": "Agent/build owner: enforce exact usable scratch and page-safe workload RAM, freeze the trusted guest bootstrap/hardening configuration and repeat boundary tests.",
    },
    {
        "id": "P06",
        "status": "PASS",
        "issue": 30,
        "result": "Explicit synthetic build-secret consumer worked; canary absent from real OCI layers/metadata and 39308 cache files. A foreign guest lacked build/cache/management paths.",
        "evidence": ["secrets-and-archives.json", "package-build.json"],
        "next": "Agent: retain this bounded primitive proof; real source/registry credential authority remains gated by P14/P15. Entrusted customer code can disclose explicit secrets.",
    },
    {
        "id": "P07",
        "status": "FAIL",
        "issue": 32,
        "result": "LUKS2/ext4/virtio-fs and acknowledged-write crash recovery worked. Full advertised usable bytes and wrong-volume authorization were not accepted.",
        "evidence": [
            "postgres-setup.json",
            "postgres-storage.json",
            "postgres-lifecycle.json",
            "post-pressure-recovery.json",
        ],
        "next": "Agent/storage owner: prove exact usable data plus independent protected/metadata reserves and wrong-volume attach rejection.",
    },
    {
        "id": "P08",
        "status": "PASS",
        "issue": 32,
        "result": "PG18.6 at 0.25 CU: actual tuning, migrations/transactions/index/TOAST/vacuum, auth negatives, 24 customer connections plus reserved admin, and 4066 pgbench transactions with zero failures.",
        "evidence": [
            "postgres-sql.json",
            "postgres-storage.json",
            "postgres-pressure.json",
        ],
        "next": "Agent: keep sizing proof scoped to the recorded bounded load; the profile remains unavailable until P07/P09 pass.",
    },
    {
        "id": "P09",
        "status": "FAIL",
        "issue": 32,
        "result": "Customer pg_default writes bypassed the selected-tablespace quota; counted growth stopped at 999972864 bytes. WAL exceeded the soft 256MiB target. WAL-only 70/85% guard stopped compute and recovery succeeded.",
        "evidence": [
            "postgres-storage.json",
            "postgres-pressure.json",
            "post-pressure-recovery.json",
        ],
        "next": "Agent/storage owner: enforce all-path relation/index/TOAST quota and total protected-system/WAL accounting; include long transactions and retained-slot pressure in retest.",
    },
    {
        "id": "P10",
        "status": "PASS",
        "issue": 34,
        "result": "Real R2 object/range/checksum/multipart and AES-GCM restore/rotation passed with replacement credentials. Supplied bucket and two disposable artifact/backup buckets had r2.dev disabled and no enabled custom domains. Scoped cross-prefix, cross-bucket and write attempts were denied. Owned objects, uploads and disposable buckets were removed.",
        "evidence": [
            "r2-provider.json",
            "r2-private-buckets.json",
            "r2-replacement-verification.json",
            "provider-access-matrix.json",
        ],
        "next": "Agent: retain bounded provider feasibility proof. Production bucket provisioning, least-privilege credential custody and actual PG base/WAL integration remain later release acceptance. No Workers deployment or Basin access is required.",
    },
    {
        "id": "P11",
        "status": "PASS",
        "issue": 33,
        "result": "Real pg_basebackup/manifest verification and continuous local WAL restore produced A before B and A,B after B on a second encrypted target. AES-GCM wrong-key/rotation checks and controlled retention metadata fixtures passed.",
        "evidence": [
            "postgres-recovery.json",
            "pitr-owned-wal.json",
            "metadata-contract-fixtures.json",
        ],
        "next": "Agent: P10 now proves real encrypted synthetic R2 transport. Integrate and accept the production base/WAL archive pipeline later. Retention calculations use controlled metadata/time, not elapsed 6-hour/month-long restore runs.",
    },
    {
        "id": "P12",
        "status": "PASS",
        "issue": 33,
        "result": "Same-volume restart/resize, independent writer lock and real PostgreSQL wire endpoint wake/reconnect worked. Manual-stop hold rejected wake; 8GB operator-pool SQL smoke worked.",
        "evidence": [
            "postgres-lifecycle.json",
            "postgres-gateway.json",
            "post-pressure-recovery.json",
        ],
        "next": "Agent: use fresh execution identities and prove old QEMU/shim/helper termination before replacement. The 8GB test is not full profile pressure acceptance or Free-pool admission.",
    },
    {
        "id": "P13",
        "status": "PASS",
        "issue": 33,
        "result": "Actual UDP management partition triggered an independent watchdog, with controller still alive; Kata termination was proved before reuse. Lost-stop/orphan fencing and a separate disposable KVM reboot were verified.",
        "evidence": [
            "node-lease-partition.json",
            "postgres-lifecycle.json",
            "vmm-reset.json",
            "termination-tests.json",
        ],
        "next": "Agent: preserve scope: native Kata SysRq reboot attempt failed; vmm-reset.json is the successful separate VM reboot proof. Production multi-host loss/recovery is later acceptance.",
    },
    {
        "id": "P14",
        "status": "BLOCKED",
        "issue": 34,
        "result": "User explicitly left GHCR blocked on 2026-11-17; no further GHCR tests are authorized until resumed. Previously, the selected management PAT authenticated and read package metadata (200), but lacked delete:packages. Preflight verified synthetic OCI source and stopped before publication; no cloud package created.",
        "evidence": [
            "ghcr-access-probe.json",
            "ghcr-provider.json",
            "local-registry.json",
            "provider-access-matrix.json",
        ],
        "next": "User deferred this integration; agent continues P15 and does not retry GHCR or request more token scopes. If explicitly resumed later, reuse the selected token and resolve cleanup authority before publication. Guest import, test-access revocation and publisher/GC separation remain unaccepted.",
    },
    {
        "id": "P15",
        "status": "BLOCKED",
        "issue": 34,
        "result": "Reused WorkOS key: password/code, selected-client JWT, refresh and revocation passed; real inbox/UI remain unproved. Reused GitHub PAT: pinned main-source transport and real HMAC-signed push-test/redelivery passed; body/signature denials and digest deduplication passed. Temporary hook deleted/GET404 and callback stopped. App JWT/installation authentication remains pending; user explicitly deferred DNS/HTTPS.",
        "evidence": [
            "workos-report.json",
            "workos-password-session.json",
            "workos-magic-auth.json",
            "reused-host-access.json",
            "github-app-discovery.json",
            "github-app-key-input-fixture.json",
            "github-pat-source.json",
            "github-webhook-access.json",
            "github-webhook-provider.json",
            "ingress-zone-access.json",
            "ingress-domain-provider.json",
            "dns-https-deferral.json",
            "provider-access-matrix.json",
        ],
        "next": "Keep real inbox/hosted UI and actual App JWT/installation gates open; a PAT cannot sign an App JWT. Source and signed repository-webhook primitives pass with the saved PAT. User explicitly deferred DNS/HTTPS: no DNS probes, permission/key requests or mutations until an explicit resume. General continuation does not resume deferred DNS/HTTPS or GHCR. Preserve shared keys and continue independent authorized work.",
    },
    {
        "id": "P16",
        "status": "BLOCKED",
        "issue": 35,
        "result": "India/INR selected; controlled arithmetic/signature/replay fixtures only. No Razorpay test credential, approved merchant/method evidence or real INR price bindings received.",
        "evidence": ["metadata-contract-fixtures.json", "provider-access-matrix.json"],
        "next": "User: provide test-mode key pair securely. Agent drives test transactions/subscriptions/reconciliation; provider-required live identity/consent is reported only if encountered.",
    },
    {
        "id": "P17",
        "status": "PASS",
        "issue": 34,
        "result": "One supplied Resend parent key verified the approved sending domain and created disposable scoped-key/webhook fixtures. Real compatibility email delivered and provider test bounce observed via signed events. Lost client response reconciled with same email ID on idempotent retry; changed payload denied409. Signature/body/timestamp negatives denied401 and duplicate event deduplicated. Owned fixtures removed, callback stopped and parent key retained.",
        "evidence": [
            "resend-access-probe.json",
            "resend-provider.json",
            "resend-tunnel-tool.json",
            "provider-access-matrix.json",
        ],
        "next": "Agent: retain bounded provider feasibility proof; implement production durable outbox, compatibility-hold UI and owned stable callback acceptance later. Receiving-server delivery does not prove inbox placement or reading. No further P17 credential is needed.",
    },
    {
        "id": "P18",
        "status": "FAIL",
        "issue": 35,
        "result": "Real MAAS 3.7.5/API2.0 PXE, allocation, Ubuntu24 deployment, SSH and release worked on dxhy4x. A 24GiB independent disk read found the synthetic canary after reported erasure, including configured-mode retries. Local power-on quarantine returns 409; API token revocation proved. No provisioning activation.",
        "evidence": [
            "maas-api-inventory.json",
            "maas-resume.json",
            "maas-target-setup.json",
            "maas-progress.json",
            "maas-lifecycle.json",
            "maas-target-verification.json",
            "maas-cloudinit-regression.json",
            "maas-sanitization.json",
            "cleanup.json",
        ],
        "next": "Agent: diagnose erase-script output/mode handling and mark_broken 403; rerun sanitization before clearing local quarantine. Corrected cloud-init module regression passed but full automatic bootstrap/enrollment needs acceptance. Physical BMC/media claims need suitable disposable physical targets. Never release sample/controller/PG hosts.",
    },
    {
        "id": "P19",
        "status": "BLOCKED",
        "issue": 27,
        "result": "Agent report and 47-profile/14-storage-option planning matrix produced. Core failures prevent aggregate acceptance; no catalog activation or invented production INR prices.",
        "evidence": [
            "capacity-matrix.json",
            "poc-status.json",
            "provider-access-matrix.json",
        ],
        "next": "Agent: attach final evidence and cleanup results, keep #27 and linear blockers open, rerun failed core gates before Story2.",
    },
]
now = datetime.datetime.now(datetime.UTC).isoformat()
for case in cases:
    case["assessedAt"] = now
    case["executor"] = "Codex agent"
    case["target"] = (
        "actual-host-20261116; dedicated nmt-poc-20261116 runtime namespace; owned resource IDs in linked evidence"
    )
    if case["id"] == "P10":
        case["target"] = (
            "Windows management client via verified TLS to real Cloudflare R2; exact bucket/prefix identities in linked evidence"
        )
    if case["id"] == "P15":
        case["target"] = (
            "Windows management client to real WorkOS/GitHub APIs; separate read-only SSH reuse check against the previously pinned supplied host"
        )
    case["acceptanceGateOpen"] = case["status"] != "PASS"
report = {
    "assessedAt": now,
    "executionStartedApproximately": "2026-11-16T13:34:00Z",
    "coreAcceptancePassed": False,
    "issue27MustRemainOpen": True,
    "definitions": {
        "PASS": "The described bounded POC primitive passed; scope and residual release acceptance remain explicit",
        "FAIL": "An exercised required boundary failed",
        "BLOCKED": "Full acceptance lacks a required baseline, credential, capability or predecessor",
    },
    "cases": cases,
}
(DESTINATION / "poc-status.json").write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps({"cases": len(cases), "coreAcceptancePassed": False}))
