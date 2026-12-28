"""Verify the red/green network evidence before preparing its status update."""

import datetime
import json
import pathlib
import subprocess

root = pathlib.Path(__file__).resolve().parents[2]
evidence = root / "docs/poc/evidence/2026-11-16-actual-host"


def report(name):
    return json.loads((evidence / name).read_text(encoding="utf-8"))


baseline = report("network-ipv6-baseline.json")
minimal = report("network-ipv6-minimal.json")
wait = report("network-ipv6-wait-probe.json")
ready = report("network-ipv6-ready-probe.json")
for value in [baseline, minimal]:
    assert value["networkStatus"] == "FAIL"
    output = value["cases"]["allowedAndDeniedGuestPaths"]["stdout"]
    assert "allowed-ipv4=project-private-ok" in output
    assert "allowed-ipv6=project-private-ok" not in output
    assert "tentative" in output
    assert all(value["cleanup"].values())
assert wait["networkStatus"] == "PASS" and wait["guestWaitSeconds"] == 4
assert ready["networkStatus"] == "PASS" and ready["guestWaitSeconds"] == 0
assert ready["waitForIpv6Ready"] is True
passed = []
for name in ["network-ipv6-full-pass-1.json", "network-ipv6-full-pass-2.json"]:
    value = report(name)
    assert value["networkStatus"] == "PASS"
    assert value["waitForIpv6Ready"] is True and value["guestWaitSeconds"] == 0
    assert len(set(value["guestBootIds"])) == 3
    assert all(value["cleanup"].values())
    output = value["cases"]["allowedAndDeniedGuestPaths"]["stdout"]
    assert "allowed-ipv4=project-private-ok" in output
    assert "allowed-ipv6=project-private-ok" in output
    assert output.count("denied:http:") == 8
    assert output.count("absent:") == 4
    assert "denied:arbitrary-mount" in output
    for case in ["allowedServerReady", "foreignServerReady"]:
        response = json.loads(value["cases"][case]["stdout"])
        assert response["localIpv4"] and response["localIpv6"]
    negative = value["cases"]["missingAddressBlocksPayload"]
    assert negative["exit"] == 53
    assert "UNEXPECTED-PAYLOAD" not in negative["stdout"]
    assert negative["durationSeconds"] < 15
    passed.append({"evidence": name, "runId": value["runId"]})
assert passed[0]["runId"] != passed[1]["runId"]
drain = report("network-ipv6-post-cleanup.json")
assert sum(drain["vmmProcessCounts"].values()) == 0
assert drain["runtimeSocketExists"] is False
assert "ActiveState=inactive" in drain["runtimeUnit"]
assessment = {
    "assessedAt": datetime.datetime.now(datetime.UTC).isoformat(),
    "poc": "P04",
    "status": "PASS",
    "scope": "Bounded real Kata dual-stack allow/deny and administrative-separation POC; production API option/identity authorization remains later acceptance",
    "rootCause": "The original client attempted IPv6 while its assigned address was still tentative during guest DAD initialization",
    "fix": "Platform-owned pre-payload readiness guard waits for the assigned address to leave tentative state; 10s guest-monotonic deadline, fail on DADFAILED/missing address. Passing guard runs have zero added fixed client delay; the unchanged fixture setup wait occurs before client boot",
    "guestDadOrFirewallRelaxed": False,
    "fullPassingRuns": passed,
    "eachFullRun": {
        "distinctGuestBootIds": 3,
        "allowedIpVersions": 2,
        "deniedNetworkTargets": 8,
        "absentManagementPaths": 4,
        "arbitraryMountDenied": True,
        "foreignServiceReadinessIndependentlyProved": True,
        "missingAddressBlockedPayload": True,
    },
    "allNewNetworkResourcesDrained": True,
    "catalogOrProductionActivation": False,
}
(evidence / "network-ipv6-assessment.json").write_text(
    json.dumps(assessment, indent=2) + "\n", encoding="utf-8"
)

result = subprocess.run(
    ["gh", "issue", "view", "27", "--repo", "nmt-solutions/nmt-paas", "--json", "body"],
    capture_output=True,
    text=True,
    encoding="utf-8",
    check=True,
)
body = json.loads(result.stdout)["body"]
old = "- [ ] **P04 — Network and administrative separation**"
new = "- [x] **P04 — Network and administrative separation**"
assert body.count(old) == 1
destination = pathlib.Path(__file__).parent
(destination / "issue-27-ipv6-body.md").write_text(
    body.replace(old, new), encoding="utf-8"
)
print(
    json.dumps(
        {
            "p04Status": "PASS",
            "fullPassingRunsVerified": len(passed),
            "postCleanupVmmCount": 0,
            "onlyIssueBodyChange": "P04 checkbox",
        }
    )
)
