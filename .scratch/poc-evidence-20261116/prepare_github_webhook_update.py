"""Validate the signed push slice without accepting the remaining P15 gates."""

import json
import pathlib

root = pathlib.Path(__file__).resolve().parents[2]
evidence = root / "docs/poc/evidence/2026-11-16-actual-host"
report_path = evidence / "github-webhook-provider.json"
report = json.loads(report_path.read_text(encoding="utf-8"))
# Provider delivery IDs exceed JavaScript's exact integer range. Preserve the
# observed integer as a decimal string before generic JSON tooling formats it.
report["providerDelivery"]["id"] = str(report["providerDelivery"]["id"])
report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
assert report["status"] == "PASS" and report["allRequiredChecksPassed"]
assert len(report["cases"]) == 14 and all(report["cleanup"].values())
assert report["appAuthenticationStatus"] == "UNTESTED"
assert report["providerDelivery"]["status_code"] == 200
assert report["providerRedeliveryDeduplicated"]
cases = report["cases"]
for name in ["bodyTamperDenied", "wrongSignatureDenied", "missingSignatureDenied"]:
    assert cases[name]["httpStatus"] == 403
assert cases["changedDeliveryIdStillDeduplicated"]["payloadDigestDeduplication"]
assert cases["ownedHookAbsent"]["httpStatus"] == 404
assert cases["sharedPatStillUsable"]["httpStatus"] == 200
push = next(item for item in report["signedEvents"] if item["event"] == "push")
assert push["signatureVerified"] and push["ref"] == "refs/heads/main"
assert push["after"] == "e9a996db722158e1eabb81987f0821aaa46f871a"
dns = json.loads(
    (evidence / "ingress-domain-provider.json").read_text(encoding="utf-8")
)
assert dns["cases"]["verifyAbsentDns-0"]["httpStatus"] == 403
assert "tunnelId" not in dns and "dnsRecordIds" not in dns
dns["dnsRecordsCreated"] = 0
dns["namedTunnelCreated"] = False
(evidence / "ingress-domain-provider.json").write_text(
    json.dumps(dns, indent=2) + "\n", encoding="utf-8"
)
matrix_path = evidence / "provider-access-matrix.json"
matrix = json.loads(matrix_path.read_text(encoding="utf-8"))
entry = next(item for item in matrix["providers"] if item["provider"] == "GitHub App")
entry.update(
    {
        "pushWebhookPrimitivesStatus": "PASS",
        "proved": "Saved PAT: repository/source main transport and actual HMAC-signed push-test callback passed. Real main ref/commit matched source proof; provider redelivery and changed-delivery-ID replay deduplicated; body/wrong/missing signature denied403. Temporary hook deleted204/GET404; callback stopped; shared PAT retained",
        "missing": "Actual App JWT/installation-token authentication and revocation remain unaccepted. PAT-compatible signed push is now verified; WorkOS hosted inbox/UI and owned-domain ingress remain separate gates",
        "qualification": "PAT-managed repository webhook invoked GitHub's test API against an existing latest push; no commit/branch/deployment created. It does not establish the actual App webhook/authentication or installation lifecycle. No additional PAT requested",
        "evidence": [
            "github-app-discovery.json",
            "github-pat-source.json",
            "github-webhook-access.json",
            "github-webhook-provider.json",
        ],
    }
)
entry = next(
    item for item in matrix["providers"] if item["provider"] == "Ingress / DNS / HTTPS"
)
if not entry.get("userDeferred", False):
    entry.update(
        {
            "proved": "Existing Cloudflare key lists the exact approved sender-domain zone and account tunnels200; temporary signed provider callbacks worked over HTTPS",
            "missing": "DNS record GET403 on the existing token. Owned-domain DNS/HTTPS stopped before any resource creation; enable Zone DNS Edit for nmtsolutions.in and ensure Account Cloudflare Tunnel Edit on the same token",
            "owner": "User updates the existing token permissions; no replacement value is needed. Agent then runs and cleans the disposable DNS/TLS/tunnel POC",
            "qualification": "Zone/tunnel read does not prove DNS write or owned-domain HTTPS. trycloudflare callbacks do not replace domain control. No Workers API used",
            "evidence": ["ingress-zone-access.json", "ingress-domain-provider.json"],
        }
    )
entry = next(item for item in matrix["providers"] if item["provider"] == "Razorpay")
entry["received"] = (
    "India/INR selected and account reportedly ready. Existing test-pair references, local env files and process configuration checked; pair unavailable. Latest Key ID form expired without submission; no secret field or billing request executed"
)
matrix_path.write_text(json.dumps(matrix, indent=2) + "\n", encoding="utf-8")
print(
    json.dumps(
        {
            "signedPushPrimitive": "PASS",
            "p15Status": "BLOCKED",
            "ownedDnsStatus": "BLOCKED: DNS403",
            "razorpayPairReceived": False,
        }
    )
)
