import json
import pathlib
import subprocess

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
CTR = [
    str(ROOT / "bin/ctr"),
    "--address",
    "/run/nmt-poc-20261116/containerd.sock",
    "--namespace",
    "nmt-poc-20261116",
]
script = """
set -eu
echo +pids > /sys/fs/cgroup/cgroup.subtree_control
mkdir /sys/fs/cgroup/customer
echo 128 > /sys/fs/cgroup/customer/pids.max
echo $$ > /sys/fs/cgroup/customer/cgroup.procs
exec su nobody -s /bin/sh -c '
    set -u
    id
    grep -E "CapEff|NoNewPriv" /proc/self/status
    printf "pids.max="; cat /sys/fs/cgroup/customer/pids.max
    if echo max > /sys/fs/cgroup/customer/pids.max 2>/dev/null; then echo FAILED-LIMIT-OVERRIDE; exit 40; else echo denied:limit-override; fi
    children=""
    for i in $(seq 1 150); do
        sleep 2 &
        children="$children $!"
    done
    wait
    printf "pids.events="; cat /sys/fs/cgroup/customer/pids.events
    printf "pids.peak="; cat /sys/fs/cgroup/customer/pids.peak
'
"""
result = subprocess.run(
    CTR
    + [
        "run",
        "--rm",
        "--runtime",
        "io.containerd.kata.v2",
        "--runtime-config-path",
        "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml",
        "--mount",
        "type=cgroup2,src=cgroup,dst=/sys/fs/cgroup,options=rw:nosuid:nodev:noexec",
        "--memory-limit",
        "256000000",
        "--cpu-quota",
        "50000",
        "--cpu-period",
        "100000",
        "docker.io/library/alpine:3.23",
        "nmt-poc-pid-trusted-launcher-child",
        "/bin/sh",
        "-c",
        script,
    ],
    capture_output=True,
    text=True,
    timeout=90,
    check=False,
)
report = {
    "candidate": "trusted guest launcher writes the PID bound, then drops to nobody with no-new-privileges before customer code",
    "exit": result.returncode,
    "stdout": result.stdout,
    "stderr": result.stderr,
    "nativeOciPidLimitStillFails": True,
}
(ROOT / "evidence/pid-launcher-child.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
