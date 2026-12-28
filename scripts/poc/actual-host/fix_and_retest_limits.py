import json
import pathlib
import re
import subprocess

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
CTR = [
    str(ROOT / "bin/ctr"),
    "--address",
    "/run/nmt-poc-20261116/containerd.sock",
    "--namespace",
    "nmt-poc-20261116",
]
CONFIG = pathlib.Path(
    "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"
)
report = {}

node = r"""
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const read = (name) => fs.readFileSync(`/sys/fs/cgroup/${name}`, 'utf8').trim();
let allocation = Buffer.alloc(230000000, 7);
console.log(JSON.stringify({ usableAllocationBytes: allocation.length, first: allocation[0], last: allocation.at(-1), memoryCurrent: read('memory.current') }));
allocation = null;
global.gc();
const before = read('memory.events');
const child = spawnSync(process.execPath, ['-e', `
    require('node:fs').writeFileSync('/proc/self/oom_score_adj', '900');
    const blocks = [];
    for (let i = 0; i < 40; i++) {
        blocks.push(Buffer.alloc(10000000, i));
    }
`], { timeout: 15000 });
console.log(JSON.stringify({ childStatus: child.status, childSignal: child.signal, eventsBefore: before, eventsAfter: read('memory.events') }));
if (child.signal !== 'SIGKILL') {
    process.exitCode = 1;
}
console.log('parent-survived-cgroup-oom');
"""
args = CTR + [
    "run",
    "--rm",
    "--runtime",
    "io.containerd.kata.v2",
    "--runtime-config-path",
    str(CONFIG),
    "--mount",
    "type=cgroup2,src=cgroup,dst=/sys/fs/cgroup,options=ro:nosuid:nodev:noexec",
    "--memory-limit",
    "256000000",
    "--cpu-quota",
    "50000",
    "--cpu-period",
    "100000",
    "docker.io/library/node:26.13.0-bookworm-slim",
    "nmt-poc-node-oom-controlled",
    "node",
    "--expose-gc",
    "-e",
    node,
]
result = subprocess.run(args, capture_output=True, text=True, timeout=100, check=False)
report["controlledOom"] = {
    "exit": result.returncode,
    "stdout": result.stdout,
    "stderr": result.stderr,
}

configuration = CONFIG.read_text()
CONFIG.write_text(
    re.sub(
        r"^sandbox_cgroup_only\s*=.*$",
        "sandbox_cgroup_only = false",
        configuration,
        flags=re.MULTILINE,
    )
)
mount = ROOT / "mounts/pids-second-config"
mount.mkdir(parents=True, exist_ok=True)
subprocess.run(
    CTR + ["images", "mount", "--rw", "docker.io/library/alpine:3.23", str(mount)],
    check=True,
    capture_output=True,
)
spec = json.loads((ROOT / "pids-spec.json").read_text())
spec["root"]["path"] = str(mount)
spec["linux"]["cgroupsPath"] = "/nmt-poc-pid-second-config"
spec["process"]["args"] = [
    "/bin/sh",
    "-c",
    'cat /sys/fs/cgroup/pids.max; test "$(cat /sys/fs/cgroup/pids.max)" = 128',
]
path = ROOT / "pids-second-config.json"
path.write_text(json.dumps(spec, indent=2))
try:
    result = subprocess.run(
        CTR
        + [
            "run",
            "--rm",
            "--runtime",
            "io.containerd.kata.v2",
            "--runtime-config-path",
            str(CONFIG),
            "--config",
            str(path),
            "nmt-poc-pid-second-config",
        ],
        capture_output=True,
        text=True,
        timeout=100,
        check=False,
    )
    report["pidAlternateCgroupMode"] = {
        "exit": result.returncode,
        "stdout": result.stdout,
        "stderr": result.stderr,
    }
finally:
    CONFIG.write_text(configuration)
    subprocess.run(
        CTR + ["images", "unmount", str(mount)], check=True, capture_output=True
    )

(ROOT / "evidence/limits-retest.json").write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report))
