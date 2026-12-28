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
CONFIG = "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"
script = """
id
grep -E 'Cap|NoNewPriv' /proc/self/status
ls -l /usr/bin/newuidmap /usr/bin/newgidmap
getcap /usr/bin/newuidmap /usr/bin/newgidmap || true
cat /proc/self/uid_map /proc/self/gid_map
unshare -Ur true; echo unshare_exit=$?
"""
report = {}
for user in ["1000:1000", "0:0"]:
    result = subprocess.run(
        CTR
        + [
            "run",
            "--rm",
            "--runtime",
            "io.containerd.kata.v2",
            "--runtime-config-path",
            CONFIG,
            "--memory-limit",
            "2000000000",
            "--cpu-quota",
            "100000",
            "--cpu-period",
            "100000",
            "--allow-new-privs",
            "--user",
            user,
            "docker.io/moby/buildkit:v0.34.2-rootless",
            "nmt-poc-priv-" + user.split(":")[0],
            "/bin/sh",
            "-c",
            script,
        ],
        capture_output=True,
        text=True,
        timeout=100,
        check=False,
    )
    report[user] = {
        "exit": result.returncode,
        "stdout": result.stdout,
        "stderr": result.stderr,
    }
(ROOT / "evidence/guest-privilege-diagnosis.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
