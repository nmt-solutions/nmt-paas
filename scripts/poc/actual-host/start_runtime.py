import json
import pathlib
import subprocess
import time
import tomllib

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
CONFIG = pathlib.Path(
    "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"
)
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
assert pathlib.Path("/opt/kata/OWNED_BY_NMT_POC_20261116").is_file()
report = {"kataConfiguration": tomllib.loads(CONFIG.read_text()), "commands": {}}


def run(label, arguments, timeout=90, required=True):
    result = subprocess.run(
        arguments, capture_output=True, text=True, timeout=timeout, check=False
    )
    entry = {
        "exit": result.returncode,
        "stdout": result.stdout[-12000:],
        "stderr": result.stderr[-5000:],
    }
    report["commands"][label] = entry
    (ROOT / "evidence/runtime-start.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )
    if required and result.returncode:
        print(json.dumps({label: entry}))
        raise RuntimeError(label + " failed")
    return result.stdout


run("kataVersion", ["/opt/kata/runtime-rs/bin/containerd-shim-kata-v2", "--version"])
qemu = report["kataConfiguration"]["hypervisor"]["qemu"]["path"]
run("qemuVersion", [qemu, "--version"])
run("ctrRunHelp", [str(ROOT / "bin/ctr"), "run", "--help"])

configuration = ROOT / "containerd.toml"
configuration.write_text(
    "version = 3\n"
    'root = "' + str(ROOT / "containerd-root") + '"\n'
    'state = "/run/nmt-poc-20261116"\n'
    'disabled_plugins = ["io.containerd.cri.v1.images", "io.containerd.cri.v1.runtime"]\n'
    '[grpc]\naddress = "/run/nmt-poc-20261116/containerd.sock"\n'
)

run(
    "startContainerd",
    [
        "systemd-run",
        "--unit=nmt-poc-20261116-containerd",
        "--collect",
        "--property=Delegate=yes",
        "--property=MemoryMax=10G",
        "--property=MemorySwapMax=0",
        "--property=CPUQuota=800%",
        "--property=TasksMax=1024",
        "--setenv=PATH="
        + str(ROOT / "bin")
        + ":/opt/kata/runtime-rs/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        str(ROOT / "bin/containerd"),
        "--config",
        str(configuration),
    ],
)
socket = pathlib.Path("/run/nmt-poc-20261116/containerd.sock")
for attempt in range(30):
    if socket.exists():
        break
    time.sleep(0.2)
assert socket.exists()

ctr = [
    str(ROOT / "bin/ctr"),
    "--address",
    str(socket),
    "--namespace",
    "nmt-poc-20261116",
]
run("plugins", ctr + ["plugins", "ls"])
run(
    "pullAlpine",
    ctr
    + ["images", "pull", "--platform", "linux/amd64", "docker.io/library/alpine:3.23"],
    timeout=300,
)
run(
    "bootGuest",
    ctr
    + [
        "run",
        "--rm",
        "--runtime",
        "io.containerd.kata.v2",
        "--runtime-config-path",
        str(CONFIG),
        "--memory-limit",
        "256000000",
        "--cpu-quota",
        "50000",
        "--cpu-period",
        "100000",
        "docker.io/library/alpine:3.23",
        "nmt-poc-first-boot",
        "/bin/sh",
        "-c",
        "uname -a; cat /proc/sys/kernel/random/boot_id; cat /sys/fs/cgroup/memory.max; cat /sys/fs/cgroup/cpu.max; cat /proc/1/comm",
    ],
    timeout=120,
    required=False,
)
print(
    json.dumps(
        {
            "versions": {
                key: value
                for key, value in report["commands"].items()
                if key in ["kataVersion", "qemuVersion"]
            },
            "guestBoot": report["commands"].get("bootGuest"),
            "configurationKeys": report["kataConfiguration"],
            "runHelp": report["commands"]["ctrRunHelp"]["stdout"],
        }
    )
)
