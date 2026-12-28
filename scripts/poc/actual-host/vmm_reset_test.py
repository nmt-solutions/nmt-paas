import json
import pathlib
import socket
import subprocess
import time

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
monitor = ROOT / "trusted-reset-qmp.sock"
serial = ROOT / "evidence/trusted-reset-serial.log"
error_file = ROOT / "evidence/trusted-reset-qemu.log"
report = {
    "scope": "trusted read-only disposable KVM guest using pinned bundled QEMU/kernel/image; no public runtime fallback or physical-host reboot"
}
arguments = [
    "/opt/kata/bin/qemu-system-x86_64",
    "-name",
    "nmt-poc-trusted-reset-node",
    "-machine",
    "q35,accel=kvm",
    "-cpu",
    "host",
    "-smp",
    "1",
    "-m",
    "512",
    "-display",
    "none",
    "-serial",
    "file:" + str(serial),
    "-monitor",
    "none",
    "-qmp",
    "unix:" + str(monitor) + ",server=on,wait=off",
    "-kernel",
    "/opt/kata/share/kata-containers/vmlinux.container",
    "-drive",
    "file=/opt/kata/share/kata-containers/kata-containers.img,format=raw,if=virtio,readonly=on",
    "-append",
    "root=/dev/vda1 rootfstype=ext4 ro console=ttyS0 panic=0 systemd.unit=kata-containers.target systemd.mask=systemd-networkd.service",
    "-device",
    "vhost-vsock-pci,guest-cid=65401",
]
report["arguments"] = arguments


def request(stream, command):
    stream.write((json.dumps({"execute": command}) + "\n").encode())
    events = []
    for attempt in range(100):
        response = json.loads(stream.readline())
        if "return" in response or "error" in response:
            return response, events
        events.append(response)
    raise RuntimeError("No QMP response")


with error_file.open("wb") as errors:
    process = subprocess.Popen(arguments, stdout=subprocess.DEVNULL, stderr=errors)
    try:
        for attempt in range(80):
            if monitor.exists() or process.poll() is not None:
                break
            time.sleep(0.1)
        assert process.poll() is None, "Trusted VM failed to start"
        with socket.socket(socket.AF_UNIX) as channel:
            channel.settimeout(8)
            channel.connect(str(monitor))
            stream = channel.makefile("rwb", buffering=0)
            report["greeting"] = json.loads(stream.readline())
            report["capabilities"], _ = request(stream, "qmp_capabilities")
            for attempt in range(60):
                log = serial.read_text(errors="replace") if serial.exists() else ""
                if "kata-agent" in log or "Kernel panic" in log:
                    break
                time.sleep(0.1)
            report["beforeResetStatus"], _ = request(stream, "query-status")
            report["bootedKernelBeforeReset"] = "Linux version" in log
            report["kernelPanicBeforeReset"] = "Kernel panic" in log
            report["resetReply"], report["eventsDuringReset"] = request(
                stream, "system_reset"
            )
            time.sleep(2)
            report["afterResetStatus"], events = request(stream, "query-status")
            report["eventsAfterReset"] = events
            report["reservationRetainedUntilTermination"] = process.poll() is None
            final_log = serial.read_text(errors="replace")
            report["linuxBootCount"] = final_log.count("Linux version")
            report["serialTail"] = final_log[-2500:]
    except (
        OSError,
        ValueError,
        RuntimeError,
        AssertionError,
        subprocess.SubprocessError,
    ) as error:
        report["errorType"] = type(error).__name__
    finally:
        process.kill()
        process.wait(timeout=10)
        report["terminationProved"] = process.poll() is not None
        if monitor.exists():
            monitor.unlink()

(ROOT / "evidence/vmm-reset.json").write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report))
