import json
import os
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
CGROUP = pathlib.Path("/sys/fs/cgroup/nmt-poc-20261116")
report = {"cases": {}}
assert CGROUP.exists()


def save():
    (ROOT / "evidence/io-and-logs.json").write_text(json.dumps(report, indent=2) + "\n")


def run(name, arguments, required=True):
    result = subprocess.run(
        arguments, capture_output=True, text=True, timeout=90, check=False
    )
    report["cases"][name] = {
        "exit": result.returncode,
        "stdout": result.stdout[-4000:],
        "stderr": result.stderr[-3000:],
    }
    save()
    if required and result.returncode:
        raise RuntimeError(name + " failed")
    return result


# Kata creates its own sandbox cgroups outside the containerd service cgroup.
# Bound that verified POC-only ancestor as well as each individual VM.
for filename, value in {
    "memory.max": "10000000000",
    "memory.swap.max": "0",
    "cpu.max": "800000 100000",
    "pids.max": "2048",
}.items():
    (CGROUP / filename).write_text(value)
report["ancestorLimits"] = {
    name: (CGROUP / name).read_text().strip()
    for name in ["memory.max", "memory.swap.max", "cpu.max", "pids.max"]
}

guard = ROOT / "io-guard"
guard.mkdir()
identifier = "nmt-poc-io-bounded"
script = "while [ ! -e /guard/go ]; do sleep 0.1; done; date +%s; dd if=/dev/zero of=/tmp/nmt-io.dat bs=1048576 count=16 conv=fsync; date +%s; rm /tmp/nmt-io.dat"
process = subprocess.Popen(
    CTR
    + [
        "run",
        "--rm",
        "--runtime",
        "io.containerd.kata.v2",
        "--runtime-config-path",
        CONFIG,
        "--mount",
        "type=bind,src=" + str(guard) + ",dst=/guard,options=rbind:ro",
        "--memory-limit",
        "256000000",
        "--cpu-quota",
        "50000",
        "--cpu-period",
        "100000",
        "docker.io/library/alpine:3.23",
        identifier,
        "/bin/sh",
        "-c",
        script,
    ],
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
    text=True,
)
leaf = CGROUP / identifier
for attempt in range(80):
    if leaf.exists():
        break
    time.sleep(0.1)
assert leaf.exists()
(leaf / "memory.max").write_text(str(256000000 + 1073741824))
(leaf / "cpu.max").write_text("75000 100000")
device = os.stat(ROOT).st_dev
major, minor = os.major(device), os.minor(device)
parent_device = (
    pathlib.Path("/sys/dev/block/" + str(major) + ":" + str(minor)).resolve().parent
    / "dev"
)
whole_device = (
    parent_device.read_text().strip()
    if parent_device.exists()
    else str(major) + ":" + str(minor)
)
try:
    (leaf / "io.max").write_text(whole_device + " rbps=4194304 wbps=4194304")
    report["ioLimit"] = (leaf / "io.max").read_text().strip()
except OSError as error:
    report["ioLimitError"] = {"type": type(error).__name__, "errno": error.errno}
report["wholeSandboxLimits"] = {
    name: (leaf / name).read_text().strip() for name in ["memory.max", "cpu.max"]
}
started = time.monotonic()
(guard / "go").touch()
output, error = process.communicate(timeout=60)
report["cases"]["boundedIoWrite"] = {
    "exit": process.returncode,
    "secondsAfterRelease": time.monotonic() - started,
    "stdout": output,
    "stderr": error,
    "bytes": 16777216,
}
save()

identifier = "nmt-poc-log-flood"
node = "const chunk = 'x'.repeat(65536); for (let i = 0; i < 200; i++) process.stdout.write(chunk); setInterval(() => {}, 1000);"
process = subprocess.Popen(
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
        identifier,
        "node",
        "-e",
        node,
    ],
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
)
limit = 10000000
retained = 0
observed = 0
while block := process.stdout.read(65536):
    observed += len(block)
    retained += min(len(block), max(0, limit - retained))
    if observed > limit:
        run(
            "terminateLogFlood",
            CTR + ["tasks", "kill", "--signal", "SIGKILL", identifier],
            required=False,
        )
        break
process.communicate(timeout=30)
report["boundedLogCollector"] = {
    "configuredBytes": limit,
    "retainedBytes": retained,
    "observedBeforeTerminationBytes": observed,
    "terminationExit": process.returncode,
    "passed": retained == limit and observed <= limit + 65536,
    "scope": "standalone collector prototype with real Kata log stream",
}
save()
print(json.dumps(report))
