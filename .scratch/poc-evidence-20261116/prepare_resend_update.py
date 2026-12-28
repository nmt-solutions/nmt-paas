"""Verify real Resend evidence and prepare only the P17 issue checkbox change."""

import json
import pathlib
import subprocess

root = pathlib.Path(__file__).resolve().parents[2]
evidence = root / "docs/poc/evidence/2026-11-16-actual-host"
report = json.loads((evidence / "resend-provider.json").read_text(encoding="utf-8"))
assert report["status"] == "PASS" and report["allRequiredChecksPassed"]
assert report["sendingDomain"]["verified"]
assert len(report["cases"]) == 22 and all(report["cleanup"].values())
cases = report["cases"]
assert cases["realProviderLostResponse"]["clientReadTimedOut"]
assert cases["realProviderLostResponse"]["upstreamStatus"] == 200
assert cases["idempotentRetry"]["httpStatus"] == 200
assert cases["changedPayloadSameKeyDenied"]["httpStatus"] == 409
assert cases["changedPayloadSameKeyDenied"]["errorName"] == "invalid_idempotent_request"
for name in [
    "rawBodyTamperDenied",
    "wrongSignatureDenied",
    "missingSignatureDenied",
    "staleTimestampDenied",
    "scopedKeyManagementDenied",
    "ownedKeyRevocationDenied",
]:
    assert cases[name]["httpStatus"] == 401
assert cases["signedDuplicateDeduplicated"]["processedEventCountUnchanged"]
assert cases["ownedWebhookAbsent"]["httpStatus"] == 404
assert cases["sharedParentStillUsable"]["httpStatus"] == 200
events = report["signedEvents"]
assert len({event["eventId"] for event in events}) == len(events) == 4
assert all(event["signatureVerified"] for event in events)
assert any(
    event["type"] == "email.delivered"
    and event["emailId"] == report["compatibilityEmailId"]
    for event in events
)
assert any(
    event["type"] == "email.bounced" and event["emailId"] == report["bounceEmailId"]
    for event in events
)
assessment = {
    "assessedAt": report["finishedAt"],
    "poc": "P17",
    "status": "PASS",
    "realProvider": "Resend",
    "runId": report["runId"],
    "realSignedEvents": len(events),
    "casesVerified": len(cases),
    "lostResponseRetryReconciled": True,
    "ownedFixturesRemoved": True,
    "sharedManagementKeyPreserved": True,
    "productionOutboxAndUiAccepted": False,
    "qualification": "Bounded provider feasibility. Receiving-server delivery is not inbox placement or human reading. Private signed payloads and recipient are excluded from evidence.",
}
(evidence / "resend-assessment.json").write_text(
    json.dumps(assessment, indent=2) + "\n", encoding="utf-8"
)
matrix_path = evidence / "provider-access-matrix.json"
matrix = json.loads(matrix_path.read_text(encoding="utf-8"))
entry = next(item for item in matrix["providers"] if item["provider"] == "Resend")
entry.update(
    {
        "status": "PASS",
        "received": "One parent API key through a secure form; reused for domain, sending-key and webhook operations. Sender/approved recipient retained privately",
        "proved": "Verified approved domain; actual compatibility-mail delivery and test bounce with four real signed events; scoped management denial401, lost-response idempotent retry200 and changed-payload409; four signature/timestamp negatives401; duplicate deduplication",
        "missing": "No remaining P17 credential input. Production durable outbox/UI, stable callback and sending-domain operational layout remain later acceptance",
        "owner": "Agent implements final notification integration and repeats release acceptance; no extra human key required for scoped/revocation tests",
        "qualification": "Uses the supplied approved From domain. Provider delivery proves receiving-server acceptance, not inbox placement or reading. Temporary Cloudflare callback required no Workers API/account token or DNS mutation",
        "cleanup": "Owned webhook deleted/GET404 and scoped sending key deleted/reuse401. Tunnel and local receiver stopped. Shared parent still reads domain200; unrelated events/content not retained",
        "evidence": [
            "resend-access-probe.json",
            "resend-provider.json",
            "resend-assessment.json",
            "resend-tunnel-tool.json",
        ],
    }
)
matrix_path.write_text(json.dumps(matrix, indent=2) + "\n", encoding="utf-8")
result = subprocess.run(
    [
        "gh",
        "issue",
        "view",
        "27",
        "--repo",
        "nmt-solutions/nmt-paas",
        "--json",
        "body,state",
    ],
    capture_output=True,
    text=True,
    encoding="utf-8",
    check=True,
)
issue = json.loads(result.stdout)
assert issue["state"] == "OPEN"
before = "- [ ] **P17 — Resend sender and delivery feasibility**"
after = "- [x] **P17 — Resend sender and delivery feasibility**"
assert issue["body"].count(before) == 1
prepared = pathlib.Path(__file__).parent / "issue-27-resend-body.md"
prepared.write_text(issue["body"].replace(before, after), encoding="utf-8")
print(
    json.dumps(
        {
            "p17Status": "PASS",
            "realSignedEvents": 4,
            "issueBodyChange": "P17 checkbox only",
            "issue27RemainsOpen": True,
        }
    )
)
