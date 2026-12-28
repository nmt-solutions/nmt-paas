import json
import math
import pathlib
import subprocess
import sys
import time

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host")
from runtime_helpers import CONFIG, CTR, ROOT, remove_container

report = {
    "runs": [],
    "samplingIntervalSeconds": 0.05,
    "physicalOverheadFloorBytes": 1073741824,
}
code = """
const fs = require('node:fs');
const read = (name) => fs.readFileSync(`/sys/fs/cgroup/${name}`, 'utf8').trim();
const allocation = Buffer.alloc(220000000, 5);
console.log(JSON.stringify({ phase: 'allocated', guestBytes: Number(read('memory.current')), allocatedBytes: allocation.length }));
const start = performance.now();
while (performance.now() - start < 2500) {
    Math.sqrt(Math.random());
}
console.log(JSON.stringify({ phase: 'loaded', guestBytes: Number(read('memory.current')), peakBytes: Number(read('memory.peak')), cpu: read('cpu.max'), memory: read('memory.max') }));
"""

for number in range(5):
    identifier = "nmt-poc-loaded-overhead-" + str(number)
    arguments = CTR + [
        "run",
        "--rm",
        "--runtime",
        "io.containerd.kata.v2",
        "--runtime-config-path",
        CONFIG,
        "--mount",
        "type=cgroup2,src=cgroup,dst=/sys/fs/cgroup,options=ro:nosuid:nodev:noexec",
        "--memory-limit",
        "256000000",
        "--cpu-quota",
        "50000",
        "--cpu-period",
        "100000",
        "docker.io/library/node:26.13.0-bookworm-slim",
        identifier,
        "node",
        "-e",
        code,
    ]
    process = subprocess.Popen(
        arguments, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
    )
    samples = []
    leaf = pathlib.Path("/sys/fs/cgroup/nmt-poc-20261116") / identifier
    limited = False
    while process.poll() is None:
        try:
            if not limited:
                (leaf / "memory.max").write_text(str(256000000 + 1073741824))
                (leaf / "cpu.max").write_text("75000 100000")
                limited = True
            samples.append(
                {
                    "wholeSandboxBytes": int((leaf / "memory.current").read_text()),
                    "wholeSandboxPeakBytes": int((leaf / "memory.peak").read_text()),
                }
            )
        except FileNotFoundError:
            pass
        time.sleep(0.05)
    output, error = process.communicate()
    entry = {
        "run": number,
        "exit": process.returncode,
        "stdout": output,
        "stderr": error,
        "samples": samples,
    }
    rows = [json.loads(line) for line in output.splitlines() if line.startswith("{")]
    entry["wholeSandboxPeakBytes"] = max(
        (sample["wholeSandboxPeakBytes"] for sample in samples), default=0
    )
    entry["guestWorkloadPeakBytes"] = max(
        (row.get("peakBytes", row.get("guestBytes", 0)) for row in rows), default=0
    )
    entry["peakDifferenceBytes"] = max(
        0, entry["wholeSandboxPeakBytes"] - entry["guestWorkloadPeakBytes"]
    )
    entry["cleanup"] = remove_container(identifier)
    report["runs"].append(entry)
    (ROOT / "evidence/workload-overhead.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )

peaks = sorted(run["peakDifferenceBytes"] for run in report["runs"])
report["empiricalP99DifferenceBytes"] = peaks[math.ceil(len(peaks) * 0.99) - 1]
report["configuredReservationBytes"] = max(
    1073741824, math.ceil(report["empiricalP99DifferenceBytes"] * 1.25)
)
report["limitations"] = (
    "Five bounded Node CPU/memory runs. Difference of host/guest high-water marks is an estimate, not synchronized unique memory or complete kernel/image-cache accounting; production p99 remains unestablished."
)
(ROOT / "evidence/workload-overhead.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps({key: value for key, value in report.items() if key != "runs"}))
