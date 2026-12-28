import json
import sys

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host")
from runtime_helpers import CONFIG, CTR, ROOT, command, remove_container

identifier = "nmt-poc-nonroot-pid-bound"
rootfs = ROOT / "mounts/nonroot-pid-bound"
rootfs.mkdir()
assert (
    command(
        CTR
        + [
            "images",
            "mount",
            "--rw",
            "docker.io/library/node:26.13.0-bookworm-slim",
            str(rootfs),
        ]
    )["exit"]
    == 0
)
spec = json.loads((ROOT / "workload-spec.json").read_text())
spec["root"]["path"] = str(rootfs)
spec["process"]["user"] = {"uid": 1000, "gid": 1000}
spec["process"]["noNewPrivileges"] = True
spec["process"]["rlimits"] = [
    {"type": "RLIMIT_NPROC", "hard": 128, "soft": 128},
    {"type": "RLIMIT_NOFILE", "hard": 1024, "soft": 1024},
]
spec["linux"]["cgroupsPath"] = "/" + identifier
code = """
const fs = require('node:fs');
const { spawn } = require('node:child_process');

let spawned = 0;
let denied = 0;
const completions = [];

for (let index = 0; index < 150; index++) {
    const child = spawn('/bin/sleep', ['3'], { stdio: 'ignore' });
    if (child.pid) {
        spawned += 1;
    }
    completions.push(new Promise((resolve) => {
        child.on('error', (error) => {
            if (error.code === 'EAGAIN') {
                denied += 1;
            }
        });
        child.on('close', resolve);
    }));
}

let rootEscalationDenied = false;
try {
    process.setuid(0);
} catch (error) {
    rootEscalationDenied = error.code === 'EPERM';
}

Promise.all(completions).then(() => {
    console.log(JSON.stringify({
        uid: process.getuid(),
        spawned,
        denied,
        rootEscalationDenied,
        limits: fs.readFileSync('/proc/self/limits', 'utf8'),
        status: fs.readFileSync('/proc/self/status', 'utf8').split('\\n').filter((line) => line.startsWith('CapEff') || line.startsWith('NoNewPrivs')),
    }));
    if (!denied || !rootEscalationDenied || spawned >= 128) {
        process.exitCode = 1;
    }
});
"""
spec["process"]["args"] = ["node", "-e", code]
path = ROOT / "nonroot-pid-bound-spec.json"
path.write_text(json.dumps(spec, indent=2))
report = {
    "scope": "Alternative candidate for nonroot app/task execution: per-UID kernel RLIMIT_NPROC plus no-new-privileges; not proof that native OCI pids.max or all builder/PG paths are fixed"
}
try:
    report["result"] = command(
        CTR
        + [
            "run",
            "--rm",
            "--runtime",
            "io.containerd.kata.v2",
            "--runtime-config-path",
            CONFIG,
            "--config",
            str(path),
            identifier,
        ],
        timeout=90,
    )
finally:
    report["cleanup"] = remove_container(identifier)
    report["unmount"] = command(CTR + ["images", "unmount", str(rootfs)])
    (ROOT / "evidence/nonroot-pid-limit.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )

print(json.dumps(report))
