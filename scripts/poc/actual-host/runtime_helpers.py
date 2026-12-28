import json
import os
import pathlib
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


def command(arguments, timeout=90):
    result = subprocess.run(
        arguments, capture_output=True, text=True, timeout=timeout, check=False
    )
    return {
        "exit": result.returncode,
        "stdout": result.stdout[-10000:],
        "stderr": result.stderr[-3000:],
    }


def owned_processes(identifier):
    processes = []
    for path in pathlib.Path("/proc").iterdir():
        if not path.name.isdigit():
            continue
        try:
            arguments = (path / "cmdline").read_bytes().split(b"\0")
            executable = arguments[0].decode(errors="replace")
            if identifier.encode() not in b" ".join(arguments):
                continue
            if not any(
                kind in executable
                for kind in [
                    "qemu-system",
                    "virtiofsd",
                    "containerd-shim-kata",
                    "containerd-shim-nmt-pid",
                ]
            ):
                continue
            if (path / "stat").read_text().split()[2] != "Z":
                processes.append({"pid": int(path.name), "executable": executable})
        except (FileNotFoundError, ProcessLookupError):
            pass
    return processes


def fence(identifier):
    assert identifier.startswith("nmt-poc-")
    leaf = pathlib.Path("/sys/fs/cgroup/nmt-poc-20261116") / identifier
    if leaf.exists():
        (leaf / "cgroup.kill").write_text("1")
    for process in owned_processes(identifier):
        descriptor = os.pidfd_open(process["pid"])
        try:
            signal.pidfd_send_signal(descriptor, signal.SIGKILL)
        finally:
            os.close(descriptor)
    for attempt in range(50):
        if not owned_processes(identifier):
            return True
        time.sleep(0.1)
    return False


def remove_container(identifier):
    assert fence(identifier), "Termination unproved; retain reservation"
    task = command(CTR + ["tasks", "delete", "--force", identifier])
    container = command(CTR + ["containers", "delete", identifier])
    return {"task": task, "container": container, "terminationProved": True}


if __name__ == "__main__":
    assert (ROOT / "OWNED_BY_NMT_POC").is_file()
    destination = ROOT / "runtime_helpers.py"
    destination.write_text(pathlib.Path(__file__).read_text())
    print(json.dumps({"helperInstalled": True}))
