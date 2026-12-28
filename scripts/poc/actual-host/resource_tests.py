import json
import math
import pathlib
import subprocess
import time

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
CTR = [
    str(ROOT / "bin/ctr"),
    "--address",
    "/run/nmt-poc-20261116/containerd.sock",
    "--namespace",
    "nmt-poc-20261116",
]
CONFIG = "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"
report = {"cases": {}, "samples": []}


def save():
    (ROOT / "evidence/resource-tests.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )


def arguments(identifier, image, memory, quota, command):
    return (
        CTR
        + [
            "run",
            "--rm",
            "--runtime",
            "io.containerd.kata.v2",
            "--runtime-config-path",
            CONFIG,
            "--mount",
            "type=cgroup2,src=cgroup,dst=/sys/fs/cgroup,options=ro:nosuid:nodev:noexec",
            "--memory-limit",
            str(memory),
            "--cpu-quota",
            str(quota),
            "--cpu-period",
            "100000",
            "--rlimit-nofile",
            "1024:1024",
            image,
            identifier,
        ]
        + command
    )


def execute(name, args, timeout=100):
    started = time.monotonic()
    result = subprocess.run(
        args, capture_output=True, text=True, timeout=timeout, check=False
    )
    entry = {
        "exit": result.returncode,
        "seconds": round(time.monotonic() - started, 3),
        "stdout": result.stdout[-14000:],
        "stderr": result.stderr[-3000:],
    }
    report["cases"][name] = entry
    save()
    return entry


node_script = r"""
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const read = (name) => fs.readFileSync(`/sys/fs/cgroup/${name}`, 'utf8').trim();
console.log(JSON.stringify({
    version: process.version,
    bootId: fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
    cpu: read('cpu.max'),
    memory: read('memory.max'),
    pids: read('pids.max'),
    fileLimits: fs.readFileSync('/proc/self/limits', 'utf8'),
}));
const before = process.cpuUsage();
const started = performance.now();
while (performance.now() - started < 4000) {
    Math.sqrt(Math.random());
}
const used = process.cpuUsage(before);
console.log(JSON.stringify({ cpuWallMilliseconds: performance.now() - started, cpuUsedMicroseconds: used.user + used.system, cpuStat: read('cpu.stat') }));
const intact = Buffer.alloc(230000000, 7);
console.log(JSON.stringify({ usableAllocationBytes: intact.length, first: intact[0], last: intact[intact.length - 1] }));
const eventsBefore = read('memory.events');
const excessive = spawnSync(process.execPath, ['-e', 'const blocks = []; for (let i = 0; i < 40; i++) blocks.push(Buffer.alloc(10000000, i));'], { timeout: 15000 });
console.log(JSON.stringify({ excessiveAllocation: { status: excessive.status, signal: excessive.signal }, eventsBefore, eventsAfter: read('memory.events') }));
console.log('survived-after-oom');
"""

execute(
    "freeNodeCpuMemory",
    arguments(
        "nmt-poc-node-resources",
        "docker.io/library/node:26.13.0-bookworm-slim",
        256000000,
        50000,
        ["node", "-e", node_script],
    ),
)

pid_script = """
set -eu
printf 'pids.max='; cat /sys/fs/cgroup/pids.max
children=''
count=0
for i in $(seq 1 150); do
    sleep 4 &
    children="$children $!"
    count=$((count + 1))
done
printf 'attempted_children=%s\\n' "$count"
cat /sys/fs/cgroup/pids.current
wait
"""
spec = json.loads((ROOT / "controlled-spec.json").read_text())
spec["linux"]["resources"]["unified"] = {"pids.max": "128"}
spec["linux"]["resources"]["pids"] = {"limit": 128}
spec["process"]["args"] = ["/bin/sh", "-c", pid_script]
mount = ROOT / "mounts/pids-root"
mount.mkdir(parents=True, exist_ok=True)
execute(
    "mountPidsRoot",
    CTR + ["images", "mount", "--rw", "docker.io/library/alpine:3.23", str(mount)],
)
spec["root"]["path"] = str(mount)
spec["linux"]["cgroupsPath"] = "/nmt-poc-pid-limit"
spec_path = ROOT / "pids-spec.json"
spec_path.write_text(json.dumps(spec, indent=2))
execute(
    "pidsLimit",
    CTR
    + [
        "run",
        "--rm",
        "--runtime",
        "io.containerd.kata.v2",
        "--runtime-config-path",
        CONFIG,
        "--config",
        str(spec_path),
        "nmt-poc-pid-limit",
    ],
)
execute("unmountPidsRoot", CTR + ["images", "unmount", str(mount)])

neighbor = subprocess.Popen(
    arguments(
        "nmt-poc-neighbor",
        "docker.io/library/alpine:3.23",
        256000000,
        50000,
        [
            "/bin/sh",
            "-c",
            "cat /proc/sys/kernel/random/boot_id; i=0; while [ $i -lt 14 ]; do echo neighbor-alive-$i; i=$((i+1)); sleep 1; done",
        ],
    ),
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
    text=True,
)

execute(
    "saturationBesideNeighbor",
    arguments(
        "nmt-poc-saturated",
        "docker.io/library/alpine:3.23",
        256000000,
        50000,
        [
            "/bin/sh",
            "-c",
            "cat /proc/sys/kernel/random/boot_id; timeout 6 sh -c 'while :; do :; done' || test $? -eq 124",
        ],
    ),
)
neighbor_output, neighbor_error = neighbor.communicate(timeout=40)
report["cases"]["neighborResponsiveness"] = {
    "exit": neighbor.returncode,
    "stdout": neighbor_output,
    "stderr": neighbor_error,
}
save()

for sample in range(5):
    process = subprocess.Popen(
        arguments(
            "nmt-poc-overhead-" + str(sample),
            "docker.io/library/alpine:3.23",
            256000000,
            50000,
            ["/bin/sh", "-c", "cat /proc/sys/kernel/random/boot_id; sleep 2"],
        ),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    measurements = []
    while process.poll() is None:
        rows = []
        for entry in pathlib.Path("/proc").iterdir():
            if not entry.name.isdigit():
                continue
            try:
                command = (
                    (entry / "cmdline")
                    .read_bytes()
                    .replace(b"\0", b" ")
                    .decode(errors="replace")
                )
                if "nmt-poc-overhead-" not in command or not any(
                    binary in command
                    for binary in ["qemu-system", "virtiofsd", "containerd-shim-kata"]
                ):
                    continue
                status = (entry / "status").read_text()
                rss = next(
                    (
                        int(line.split()[1]) * 1024
                        for line in status.splitlines()
                        if line.startswith("VmRSS:")
                    ),
                    0,
                )
                cgroup = (entry / "cgroup").read_text().strip()
                rows.append(
                    {
                        "pid": int(entry.name),
                        "rss": rss,
                        "cgroup": cgroup,
                        "kind": "qemu" if "qemu-system" in command else "helper",
                    }
                )
            except (FileNotFoundError, PermissionError, ProcessLookupError):
                pass
        measurements.append(
            {"rssBytes": sum(row["rss"] for row in rows), "processes": rows}
        )
        time.sleep(0.1)
    output, error = process.communicate()
    report["samples"].append(
        {
            "run": sample,
            "exit": process.returncode,
            "stdout": output,
            "stderr": error,
            "measurements": measurements,
        }
    )
    save()

peaks = sorted(
    max((entry["rssBytes"] for entry in sample["measurements"]), default=0)
    for sample in report["samples"]
)
report["overheadSummary"] = {
    "runs": len(peaks),
    "samplingIntervalSeconds": 0.1,
    "wholeSandboxRssPeaks": peaks,
    "empiricalP99PeakBytes": peaks[math.ceil(0.99 * len(peaks)) - 1],
    "sampleLimit": "Five boot/sleep runs; a small empirical sample, not a production percentile guarantee. RSS is not unique physical memory and does not include all kernel/cache overhead.",
}
save()
print(
    json.dumps({"cases": report["cases"], "overheadSummary": report["overheadSummary"]})
)
