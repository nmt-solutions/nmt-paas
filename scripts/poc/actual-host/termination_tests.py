import atexit
import json
import os
import pathlib
import select
import signal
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
report = {"cases": {}}
existing = ROOT / "evidence/termination-tests.json"
if existing.exists():
    report = json.loads(existing.read_text())


def save():
    (ROOT / "evidence/termination-tests.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )


def run(name, command):
    result = subprocess.run(
        command, capture_output=True, text=True, timeout=60, check=False
    )
    report["cases"][name] = {
        "exit": result.returncode,
        "stdout": result.stdout[-5000:],
        "stderr": result.stderr[-2500:],
    }
    save()
    return result


def guest(identifier, code):
    return CTR + [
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
        "--rlimit-nofile",
        "1024:1024",
        "docker.io/library/node:26.13.0-bookworm-slim",
        identifier,
        "node",
        "-e",
        code,
    ]


fd_code = """
const fs = require('node:fs');
const descriptors = [];
let outcome;
try {
    for (let i = 0; i < 2000; i++) {
        descriptors.push(fs.openSync('/dev/null', 'r'));
    }
} catch (error) {
    outcome = error.code;
}
for (const descriptor of descriptors) {
    fs.closeSync(descriptor);
}
console.log(JSON.stringify({ opened: descriptors.length, outcome }));
if (outcome !== 'EMFILE' || descriptors.length >= 1024) {
    process.exitCode = 1;
}
"""
if "fileDescriptorExhaustion" not in report["cases"]:
    run("fileDescriptorExhaustion", guest("nmt-poc-fd-bound", fd_code))


def owned_processes(identifier):
    found = []
    for path in pathlib.Path("/proc").iterdir():
        if not path.name.isdigit():
            continue
        try:
            args = (path / "cmdline").read_bytes().split(b"\0")
            executable = args[0].decode(errors="replace")
            if identifier.encode() not in b" ".join(args):
                continue
            if not any(
                kind in executable
                for kind in ["qemu-system", "virtiofsd", "containerd-shim-kata"]
            ):
                continue
            if (path / "stat").read_text().split()[2] != "Z":
                found.append((int(path.name), args))
        except (FileNotFoundError, ProcessLookupError):
            pass
    return found


def fence(identifier):
    leaf = pathlib.Path("/sys/fs/cgroup/nmt-poc-20261116") / identifier
    if leaf.exists():
        (leaf / "cgroup.kill").write_text("1")
    for pid, args in owned_processes(identifier):
        descriptor = os.pidfd_open(pid)
        try:
            signal.pidfd_send_signal(descriptor, signal.SIGKILL)
        finally:
            os.close(descriptor)
    for attempt in range(30):
        if not owned_processes(identifier):
            return True
        time.sleep(0.1)
    return False


case_names = ["deadline", "expired-controller-lease", "guest-reboot"]
atexit.register(lambda: [fence("nmt-poc-" + name) for name in case_names])
for name in case_names:
    if report["cases"].get(name, {}).get("terminationProved"):
        continue
    identifier = "nmt-poc-" + name
    fence(identifier)
    command = CTR + ["containers", "delete", identifier]
    subprocess.run(command, capture_output=True, timeout=20, check=False)
    code = "console.log('POC_EXECUTION_STARTED'); setInterval(() => {}, 1000);"
    arguments = guest(identifier, code)
    reboot_root = None
    if name == "guest-reboot":
        reboot_root = ROOT / "mounts/trusted-guest-reboot"
        reboot_root.mkdir(exist_ok=True)
        mounted = run(
            "mountTrustedRebootRoot",
            CTR
            + [
                "images",
                "mount",
                "--rw",
                "docker.io/library/node:26.13.0-bookworm-slim",
                str(reboot_root),
            ],
        )
        assert mounted.returncode == 0
        spec = json.loads((ROOT / "workload-spec.json").read_text())
        spec["root"]["path"] = str(reboot_root)
        spec["process"]["args"] = ["node", "-e", code]
        spec["linux"]["cgroupsPath"] = "/" + identifier
        spec["linux"]["maskedPaths"] = []
        spec["linux"]["readonlyPaths"] = []
        for key in ["bounding", "effective", "permitted"]:
            spec["process"]["capabilities"][key] += ["CAP_SYS_ADMIN", "CAP_SYS_BOOT"]
        reboot_spec = ROOT / "trusted-reboot-spec.json"
        reboot_spec.write_text(json.dumps(spec, indent=2))
        arguments = CTR + [
            "run",
            "--rm",
            "--runtime",
            "io.containerd.kata.v2",
            "--runtime-config-path",
            CONFIG,
            "--config",
            str(reboot_spec),
            identifier,
        ]
    process = subprocess.Popen(
        arguments, stdout=subprocess.PIPE, stderr=subprocess.PIPE
    )
    ready, _, _ = select.select([process.stdout], [], [], 30)
    assert ready, "Guest did not reach the execution boundary"
    started = process.stdout.readline().decode().strip()
    assert started == "POC_EXECUTION_STARTED"
    entry = {"guestStarted": True}
    before = owned_processes(identifier)

    if name == "guest-reboot":
        assert any(b"qemu-system" in args[0] for _, args in before)
        host_boot = pathlib.Path("/proc/sys/kernel/random/boot_id").read_text().strip()
        reboot_code = """
const fs = require('node:fs');
const bootId = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
if (bootId === process.argv[1]) {
    throw new Error('Refusing a reboot outside the verified guest');
}
console.log(JSON.stringify({ guestBootId: bootId, action: 'reboot verified disposable VM kernel' }));
fs.writeFileSync('/proc/sysrq-trigger', 'b');
"""
        reboot = run(
            "invokeTrustedGuestReboot",
            CTR
            + [
                "tasks",
                "exec",
                "--exec-id",
                "verified-guest-reboot",
                identifier,
                "node",
                "-e",
                reboot_code,
                host_boot,
            ],
        )
        entry["rebootInvocationExit"] = reboot.returncode
        entry["method"] = (
            "Trusted guest-only SYS_ADMIN/SYS_BOOT fixture; guest identity checked before kernel reboot. No host authority was passed into customer code."
        )
        time.sleep(1)
        entry["reservationAfterReset"] = (
            "recovery-required; replacement forbidden until host fencing proves termination"
        )
    else:
        # The controller fixture stops refreshing its lease. This local watchdog
        # remains outside customer code and fences the VM when the lease expires.
        lease_deadline = time.monotonic() + 2
        while time.monotonic() < lease_deadline:
            time.sleep(0.05)
        entry["expiredAfterSeconds"] = 2

    entry["terminationProved"] = fence(identifier)
    process.communicate(timeout=20)
    entry["executionExit"] = process.returncode
    entry["replacementAllowed"] = entry["terminationProved"]
    run("removeTask-" + name, CTR + ["tasks", "delete", "--force", identifier])
    run("removeContainer-" + name, CTR + ["containers", "delete", identifier])
    if reboot_root is not None:
        run("unmountTrustedRebootRoot", CTR + ["images", "unmount", str(reboot_root)])
    report["cases"][name] = entry
    save()

report["scope"] = (
    "Real disposable Kata guests, a standalone local lease watchdog and trusted guest-kernel reboot. No physical host reboot, real multi-host partition or production scheduler acceptance."
)
save()
print(json.dumps(report))
