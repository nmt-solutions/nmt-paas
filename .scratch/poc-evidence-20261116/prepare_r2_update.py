"""Validate recorded R2 outcomes and prepare reviewable issue updates."""

import hashlib
import json
import pathlib
import subprocess

root = pathlib.Path(__file__).resolve().parents[2]
evidence = root / "docs/poc/evidence/2026-11-16-actual-host"
reports = {
    name: json.loads((evidence / name).read_text(encoding="utf-8"))
    for name in [
        "r2-provider.json",
        "r2-private-buckets.json",
        "r2-replacement-verification.json",
    ]
}
objects = reports["r2-provider.json"]
buckets = reports["r2-private-buckets.json"]
replacement = reports["r2-replacement-verification.json"]
assert objects["objectProtocolStatus"] == "PASS"
assert all(case["passed"] for case in objects["cases"].values())
assert buckets["privateBucketsStatus"] == "PASS"
assert buckets["disposableBucketSeparationValidated"] is True
assert all(case["passed"] for case in buckets["cases"].values())
assert replacement["replacementVerified"] is True
assert replacement["providedBucketPrivate"] is True
assert objects["cleanup"]["ownedObjectsRemaining"] == 0
assert objects["cleanup"]["ownedMultipartRemaining"] == 0
assert buckets["cleanup"]["ownedBucketsRemaining"] == 0

result = subprocess.run(
    [
        "gh",
        "issue",
        "view",
        "27",
        "--repo",
        "nmt-solutions/nmt-paas",
        "--json",
        "body",
    ],
    capture_output=True,
    text=True,
    encoding="utf-8",
    check=True,
)
body = json.loads(result.stdout)["body"]
old = "- [ ] **P10 — Private R2 protocol and key custody**"
new = "- [x] **P10 — Private R2 protocol and key custody**"
assert body.count(old) == 1
updated = body.replace(old, new)
directory = pathlib.Path(__file__).parent
(directory / "issue-27-r2-body.md").write_text(updated, encoding="utf-8")

comment = f"""P10 — **PASS**, actual Cloudflare R2, assessed {objects["checkedAt"]}.

Replacement API Token Value, Access Key ID and Secret Access Key were received through three separate secure forms. Their values remain private outside the repository and command arguments. Tests ran from the Windows management client over verified TLS; no parent credential was supplied to a guest.

| Check | Observed |
| --- | --- |
| Supplied `nmt-paas` public settings | Configuration GETs 200; r2.dev disabled, no custom domains |
| Object put/get/head/list/delete | PASS; SHA-256 equality, bounded range 206, bad MD5 rejected 400 |
| Multipart success/failure/abort | PASS; incorrect completion rejected, valid payload matched, aborted object absent |
| Encrypted synthetic backup | Two AES-256-GCM versions restored, separate private recovery keys, wrong keys rejected |
| Short-lived scoped credentials | Authorized reads 200; foreign-prefix, backup-prefix and write attempts 403 |
| Separate private artifact/backup buckets | Two unique disposable buckets private; authorized reads 200; cross-bucket reads denied both ways with 403 |
| Cleanup | Zero owned objects/uploads; both disposable buckets deleted, HEAD 404 |

Unsigned S3 requests returned 400 `InvalidArgument` requiring Authorization; public-domain privacy was independently checked through configuration GETs. Existing settings and unrelated contents were untouched. Earlier local-only/pre-replacement reports and two corrected harness-expectation attempts remain historical evidence.

Cloudflare's **Workers R2 Storage Read** is an R2 configuration permission. The supplied Write authority additionally allowed disposable bucket create/delete through S3. Configuration REST calls used GET only; no Worker deployment/execution or Basin access was used. [Official permission definitions](https://developers.cloudflare.com/r2/api/tokens/).

Reproducible sources: `scripts/poc/actual-host/r2_provider_test.py` and `r2_bucket_separation_test.py`; private references are supplied via `--private-directory`. Management dependencies are pinned in `requirements-management.txt`. Sanitized reports are in `docs/poc/evidence/2026-11-16-actual-host/`: `r2-provider.json`, `r2-private-buckets.json`, `r2-replacement-verification.json`. These workspace artifacts are not yet committed.

P10 has no remaining credential blocker. This proves bounded provider feasibility; final production resources, credential broker/custody and PG base/WAL integration still need implementation and release acceptance. #34 remains open for P14/P15/P17, and #27 remains open for failed core gates. No catalog profile or production capability is activated.
"""
(directory / "r2-p10-comment.md").write_text(comment, encoding="utf-8")
print(
    json.dumps(
        {
            "objectCasesPassed": len(objects["cases"]),
            "privateBucketCasesPassed": len(buckets["cases"]),
            "issueBodyOnlyChange": "P10 checkbox",
            "originalIssueBodySha256": hashlib.sha256(body.encode()).hexdigest(),
        }
    )
)
