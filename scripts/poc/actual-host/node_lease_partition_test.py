import argparse
import hashlib
import hmac
import json
import os
import select
import socket
import subprocess
import sys
import time

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host")
from runtime_helpers import (
    CONFIG,
    CTR,
    ROOT,
    command,
    fence,
    owned_processes,
    remove_container,
)

IDENTIFIER = "nmt-poc-partitioned-execution-2"
KEY = ROOT / "secrets/node-lease-poc.key"
RESULT = ROOT / "evidence/node-lease-partition.json"
PORT = 19616


def controller():
    key = KEY.read_bytes()
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as channel:
        sequence = 0
        while True:
            payload = str(sequence).encode()
            signature = hmac.new(key, payload, hashlib.sha256).hexdigest().encode()
            try:
                channel.sendto(payload + b":" + signature, ("127.0.0.1", PORT))
            except OSError:
                # A network outage must not terminate the controller fixture.
                pass
            sequence += 1
            time.sleep(0.2)


def watchdog():
    key = KEY.read_bytes()
    last_sequence = -1
    last_received = time.monotonic()
    report = {
        "validHeartbeats": 0,
        "invalidHeartbeats": 0,
        "watchdogPid": os.getpid(),
        "leaseSeconds": 2,
    }
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as channel:
        channel.bind(("127.0.0.1", PORT))
        channel.settimeout(0.1)
        while True:
            try:
                packet, _ = channel.recvfrom(1024)
                payload, signature = packet.split(b":", 1)
                expected = hmac.new(key, payload, hashlib.sha256).hexdigest().encode()
                if (
                    hmac.compare_digest(expected, signature)
                    and int(payload) > last_sequence
                ):
                    last_sequence = int(payload)
                    last_received = time.monotonic()
                    report["validHeartbeats"] += 1
                else:
                    report["invalidHeartbeats"] += 1
            except TimeoutError:
                pass
            except (ValueError, TypeError):
                report["invalidHeartbeats"] += 1
            if report["validHeartbeats"] >= 3:
                (ROOT / "lease-watchdog-ready").touch()
            if time.monotonic() - last_received > 2:
                report["leaseExpired"] = True
                report["terminationProved"] = fence(IDENTIFIER)
                report["replacementAllowed"] = report["terminationProved"]
                RESULT.write_text(json.dumps(report, indent=2) + "\n")
                return


def main():
    if not KEY.exists():
        KEY.write_bytes(os.urandom(32))
        KEY.chmod(0o600)
    ready_file = ROOT / "lease-watchdog-ready"
    if ready_file.exists():
        ready_file.unlink()
    output = ROOT / "node-watchdog.log"
    daemon = sender = execution = None
    report = {}
    table = "nmt_poc_lease_20261116"
    try:
        with output.open("wb") as log:
            daemon = subprocess.Popen(
                [sys.executable, __file__, "--watchdog"],
                stdout=log,
                stderr=log,
                start_new_session=True,
            )
            sender = subprocess.Popen(
                [sys.executable, __file__, "--controller"],
                stdout=log,
                stderr=log,
                start_new_session=True,
            )
            for attempt in range(60):
                if (ROOT / "lease-watchdog-ready").exists():
                    break
                time.sleep(0.1)
            assert (ROOT / "lease-watchdog-ready").exists()
            code = "console.log('POC_LEASE_EXECUTION_STARTED'); setInterval(() => {}, 1000);"
            execution = subprocess.Popen(
                CTR
                + [
                    "run",
                    "--rm",
                    "--runtime",
                    "io.containerd.kata.v2",
                    "--runtime-config-path",
                    CONFIG,
                    "--memory-limit",
                    "256000000",
                    "--cpu-quota",
                    "50000",
                    "--cpu-period",
                    "100000",
                    "docker.io/library/node:26.13.0-bookworm-slim",
                    IDENTIFIER,
                    "node",
                    "-e",
                    code,
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )
            readable, _, _ = select.select([execution.stdout], [], [], 30)
            assert (
                readable
                and b"POC_LEASE_EXECUTION_STARTED" in execution.stdout.readline()
            )
            assert daemon.poll() is None and sender.poll() is None
            report["guestRunningBeforePartition"] = bool(owned_processes(IDENTIFIER))
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as channel:
                channel.sendto(b"999999:invalid-signature", ("127.0.0.1", PORT))
            rules = ROOT / "lease-partition.nft"
            rules.write_text(f"""
table inet {table} {{
    chain output {{
        type filter hook output priority -200; policy accept;
        ip daddr 127.0.0.1 udp dport {PORT} counter drop
    }}
}}
""")
            applied = command(["nft", "-f", str(rules)])
            report["partitionRuleResult"] = applied
            assert applied["exit"] == 0
            partitioned = time.monotonic()
            daemon.wait(timeout=10)
            report.update(json.loads(RESULT.read_text()))
            report["controllerStillRunningDuringPartition"] = sender.poll() is None
            report["controllerPid"] = sender.pid
            report["expiryToObservedTerminationSeconds"] = (
                time.monotonic() - partitioned
            )
            report["firewallCounters"] = command(
                ["nft", "list", "table", "inet", table]
            )["stdout"]
            report["independentHostProcessCheck"] = not owned_processes(IDENTIFIER)
            report["watchdogIndependentOfController"] = (
                report["watchdogPid"] != sender.pid
            )
            report["scope"] = (
                "Real loopback UDP management-heartbeat partition and independent node watchdog fencing a real Kata VM. No physical-host reboot or production multi-host scheduler acceptance."
            )
    finally:
        command(["nft", "delete", "table", "inet", table])
        for process in [daemon, sender]:
            if process is not None and process.poll() is None:
                process.kill()
                process.wait(timeout=10)
        report["cleanup"] = remove_container(IDENTIFIER)
        if execution is not None:
            execution.communicate(timeout=20)
        RESULT.write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--controller", action="store_true")
    parser.add_argument("--watchdog", action="store_true")
    args = parser.parse_args()
    if args.controller:
        controller()
    elif args.watchdog:
        watchdog()
    else:
        main()
