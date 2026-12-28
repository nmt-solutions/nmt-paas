"""Read-only checks for the November evidence and December scheduling decision."""

import errno
import hashlib
import json
import unittest
from pathlib import Path
from unittest.mock import patch

from scratch_quota import check_allocation, scratch_hard_limit_kib

ROOT = Path(__file__).resolve().parents[3]
EVIDENCE = ROOT / "docs/poc/evidence/2026-11-16-actual-host"


def evidence(name):
    return json.loads((EVIDENCE / (name + ".json")).read_bytes())


class Review(unittest.TestCase):
    def test_quota_probe_requires_a_real_quota_denial(self):
        with patch("os.posix_fallocate", create=True) as allocate:
            allocate.side_effect = [None, OSError(errno.EDQUOT, "quota exceeded")]
            check_allocation(4, 2_000_000_000, 2_000_003_072, 4096)
            allocate.assert_called_with(4, 2_000_003_072, 4096)

            allocate.side_effect = [None, None]
            with self.assertRaises(RuntimeError):
                check_allocation(4, 2_000_000_000, 2_000_003_072, 4096)

            allocate.side_effect = [None, OSError(errno.ENOSPC, "volume full")]
            with self.assertRaises(OSError):
                check_allocation(4, 2_000_000_000, 2_000_003_072, 4096)

    def test_build_scratch_excludes_filesystem_headroom(self):
        catalog = json.loads(
            (ROOT / "docs/config/platform-defaults.v1.json").read_bytes()
        )
        requested = catalog["buildProfiles"]["build-free"]["scratchBytes"]
        block = 4096
        old_available = 2_189_979_648
        self.assertGreater(old_available, requested + block)
        for baseline in (0, 4, 16):
            limit = scratch_hard_limit_kib(requested, block, baseline)
            usable = (limit - baseline) * 1024
            self.assertGreaterEqual(usable, requested)
            self.assertLess(usable, requested + block)
            self.assertEqual(usable % block, 0)
        self.assertEqual(scratch_hard_limit_kib(256_000_000, block, 4), 250_004)

    def test_report_coverage(self):
        # Never regenerate the manifest while checking the original measurements.
        hashes = evidence("sha256-manifest")
        for name, digest in hashes.items():
            actual = hashlib.sha256((EVIDENCE / name).read_bytes()).hexdigest()
            self.assertEqual(actual, digest, name)

        cases = evidence("poc-status")["cases"]
        self.assertEqual(
            [case["id"] for case in cases], [f"P{i:02}" for i in range(20)]
        )
        for case in cases:
            self.assertTrue(case["evidence"] and case["next"], case["id"])
            for name in case["evidence"]:
                self.assertTrue((EVIDENCE / name).is_file(), name)
                if "/" not in name:
                    self.assertIn(name, hashes)

        capacity = evidence("capacity-matrix")
        self.assertEqual(len(capacity["profiles"]), 47)
        self.assertEqual(len(capacity["storageOptions"]), 14)
        for row in capacity["profiles"] + capacity["storageOptions"]:
            self.assertFalse(row["activationAllowed"])
        self.assertEqual(len(evidence("provider-access-matrix")["providers"]), 8)

    def test_recovery_and_fencing(self):
        backup = evidence("postgres-recovery")
        self.assertEqual(backup["cases"]["verifyBackupManifest"]["exit"], 0)
        self.assertTrue(backup["wrongKeyRejected"])
        self.assertTrue(backup["rotatedKeyRestoresIdenticalBytes"])
        self.assertEqual(backup["cases"]["verifyTarget-beforeB"]["observed"], "A")
        # The first archive was incomplete. Use the corrected after-commit run.
        self.assertEqual(evidence("pitr-owned-wal")["targetResult"]["observed"], "A,B")

        lifecycle = evidence("postgres-lifecycle")
        cases = lifecycle["cases"]
        committed = cases["crashRecoveredMarkers"]["stdout"]
        self.assertIn("acknowledged-without-checkpoint", committed)
        self.assertEqual(cases["dataAfterResizeReconnect"]["stdout"], committed)
        fencing = lifecycle["fencing"]
        self.assertTrue(fencing["secondWriterRejected"])
        self.assertFalse(fencing["unknownTerminationReservation"]["replacementAllowed"])

        gateway = evidence("postgres-gateway")
        self.assertEqual(
            gateway["cases"]["stableEndpointWakesLargerProfile"]["exit"], 0
        )
        self.assertNotEqual(gateway["cases"]["manualHoldDoesNotWake"]["exit"], 0)
        self.assertEqual(gateway["startsAfterManualHold"], gateway["starts"])
        lease = evidence("node-lease-partition")
        self.assertTrue(lease["controllerStillRunningDuringPartition"])
        self.assertTrue(lease["leaseExpired"] and lease["terminationProved"])
        reboot = evidence("vmm-reset")
        self.assertEqual(reboot["linuxBootCount"], 2)
        self.assertTrue(reboot["terminationProved"])

    def test_implementation_is_independent_of_release(self):
        path = ROOT / ".scratch/nmt-platform-tickets/manifest.json"
        tickets = json.loads(path.read_bytes())["tickets"]
        blockers = {t["issueNumber"]: set(t["nativeBlockers"]) for t in tickets}
        self.assertEqual(blockers[36], {29})
        self.assertEqual(blockers[29], {26})
        self.assertEqual(blockers[26], set())
        self.assertTrue(set(range(30, 36)).issubset(blockers[27]))
        for issue in range(30, 36):
            self.assertTrue(blockers[issue] <= {29}, issue)
        for issue in range(37, 122):
            self.assertEqual(blockers[issue], {issue - 1}, issue)
        self.assertEqual(blockers[122], {27, 121})

        owners = [(poc, t["issueNumber"]) for t in tickets for poc in t.get("pocs", [])]
        cases = evidence("poc-status")["cases"]
        self.assertCountEqual(owners, [(case["id"], case["issue"]) for case in cases])


if __name__ == "__main__":
    unittest.main()
