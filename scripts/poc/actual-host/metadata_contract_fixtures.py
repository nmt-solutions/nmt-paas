import argparse
import hashlib
import hmac
import json
import math
import pathlib

SEGMENT_BYTES = 16 * 1024**2


def retention(
    hours,
    maximum_seconds,
    segments_per_hour,
    change_cap,
    object_cap,
    missing_index=None,
):
    end = hours * 3600
    interval = 3600 // segments_per_hour
    segments = [
        (index * interval, (index + 1) * interval)
        for index in range(hours * segments_per_hour)
        if index != missing_index
    ]
    bases = list(range(0, end + 1, 3600))
    initial_start = max(0, end - maximum_seconds)
    starts = sorted({initial_start, *(base for base in bases if base >= initial_start)})
    for start in starts:
        anchor = max(base for base in bases if base <= start)
        needed = [segment for segment in segments if segment[0] >= anchor]
        expected_count = (end - anchor) // interval
        if len(needed) != expected_count:
            continue
        change_bytes = len(needed) * SEGMENT_BYTES
        object_bytes = 40000000 + change_bytes
        if change_cap is not None and change_bytes > change_cap:
            continue
        if object_bytes > object_cap:
            continue
        return {
            "windowSeconds": end - start,
            "baseAtSeconds": anchor,
            "retainedWalSegments": len(needed),
            "changeBytes": change_bytes,
            "objectBytes": object_bytes,
        }
    return {"windowSeconds": 0, "restoreUnavailable": True}


def provisioning_fixture():
    inventory = {}
    creates = 0
    request_id = "fixture-request-1"
    # The provider applied the allocation, then its response was lost. The
    # adapter reconciles the immutable request identity before considering retry.
    creates += 1
    inventory[request_id] = {
        "machine": "owned-disposable-fixture",
        "state": "allocated",
        "purpose": "ephemeral",
    }
    reconciled = inventory.get(request_id)
    if reconciled is None:
        creates += 1
    assert creates == 1 and reconciled["machine"] == "owned-disposable-fixture"
    release_denials = {
        purpose: purpose != "ephemeral"
        for purpose in ["controller", "persistent-database", "ephemeral"]
    }
    assert release_denials["controller"] and release_denials["persistent-database"]
    return {
        "fixtureOnly": True,
        "lostResponseCreates": creates,
        "reconciledMachine": reconciled["machine"],
        "releaseDenied": release_denials,
        "realMaasPassed": False,
        "missing": "Identified controller API URL/key and explicitly authorized disposable machine system IDs",
    }


def billing_fixture():
    period_seconds = 30 * 86400
    remaining_seconds = 15 * 86400
    # Synthetic 100/200-INR fees exercise arithmetic; they are not NMT prices.
    delta_paise = 20000 - 10000
    prorated_paise = math.ceil(delta_paise * remaining_seconds / period_seconds)
    incremental_cu_hours = (8000 - 2000) * remaining_seconds // period_seconds
    assert prorated_paise == 5000 and incremental_cu_hours == 3000
    key = b"synthetic-webhook-contract-key-not-a-provider-credential"
    body = b'{"event":"payment.captured","id":"fixture-payment-1"}'
    signature = hmac.new(key, body, hashlib.sha256).hexdigest()
    assert hmac.compare_digest(
        signature, hmac.new(key, body, hashlib.sha256).hexdigest()
    )
    assert not hmac.compare_digest(
        signature, hmac.new(key, body + b" ", hashlib.sha256).hexdigest()
    )
    fulfilled = set()
    grants = 0
    for event in [
        "subscription.authenticated",
        "payment.captured",
        "payment.captured",
        "payment.authorized",
    ]:
        if event == "payment.captured" and "fixture-payment-1" not in fulfilled:
            fulfilled.add("fixture-payment-1")
            grants += 1
    assert grants == 1
    return {
        "fixtureOnly": True,
        "currency": "INR",
        "syntheticProratedPaise": prorated_paise,
        "syntheticIncrementalCuHours": incremental_cu_hours,
        "captureGrantsAfterDuplicateAndReorderedEvents": grants,
        "mandateAuthenticationGrants": 0,
        "rawBodyTamperRejected": True,
        "realRazorpayPassed": False,
        "scope": "Arithmetic/signature/idempotency contract fixtures; no merchant, payment capture, checkout or actual provider event verified",
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--catalog", required=True)
    parser.add_argument("--report", required=True)
    args = parser.parse_args()
    catalog = json.loads(pathlib.Path(args.catalog).read_text())
    free = catalog["plans"]["free"]
    free_pg = free["postgresql"]
    cases = {}
    cases["freeSixHourWindow"] = retention(
        8,
        free_pg["maxRestoreHistorySeconds"],
        4,
        free_pg["maxRestoreHistoryChangeBytes"],
        free["maxBackupObjectBytes"],
    )
    assert cases["freeSixHourWindow"]["windowSeconds"] == 21600
    cases["freeByteCapShortensWindow"] = retention(
        8,
        free_pg["maxRestoreHistorySeconds"],
        12,
        free_pg["maxRestoreHistoryChangeBytes"],
        free["maxBackupObjectBytes"],
    )
    assert cases["freeByteCapShortensWindow"]["windowSeconds"] == 14400
    cases["newDatabaseHasOnlyTwoHours"] = retention(
        2,
        free_pg["maxRestoreHistorySeconds"],
        4,
        free_pg["maxRestoreHistoryChangeBytes"],
        free["maxBackupObjectBytes"],
    )
    assert cases["newDatabaseHasOnlyTwoHours"]["windowSeconds"] == 7200
    cases["missingWalCannotPreserveFalseWindow"] = retention(
        8,
        free_pg["maxRestoreHistorySeconds"],
        4,
        free_pg["maxRestoreHistoryChangeBytes"],
        free["maxBackupObjectBytes"],
        missing_index=20,
    )
    assert cases["missingWalCannotPreserveFalseWindow"]["windowSeconds"] < 21600
    for name, hours in [("starter", 168), ("pro", 720)]:
        plan = catalog["plans"][name]
        cases[name + "MaximumWindowMetadata"] = retention(
            hours,
            plan["postgresql"]["maxRestoreHistorySeconds"],
            4,
            plan["postgresql"]["maxRestoreHistoryChangeBytes"],
            plan["maxBackupObjectBytes"],
        )
        assert cases[name + "MaximumWindowMetadata"]["windowSeconds"] == hours * 3600
    report = {
        "kind": "CONTROLLED_METADATA_AND_ADAPTER_FIXTURES",
        "catalogVersion": catalog["catalogVersion"],
        "retention": cases,
        "retentionScope": "Synthetic time/size metadata with whole-WAL-segment accounting. Real base/WAL restores are recorded separately. This does not establish elapsed six-hour/paid production history or actual R2/MAAS/Razorpay access.",
        "billing": billing_fixture(),
        "provisioning": provisioning_fixture(),
    }
    pathlib.Path(args.report).write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report))


if __name__ == "__main__":
    main()
