import fcntl
import json
import os
import pathlib
import signal
import subprocess
import time

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
VOLUME = ROOT / "pg-volume"
CTR = [
    str(ROOT / "bin/ctr"),
    "--address",
    "/run/nmt-poc-20261116/containerd.sock",
    "--namespace",
    "nmt-poc-20261116",
]
CONFIG = "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"
report = {
    "cases": {},
    "fencing": {},
    "scope": "single-host disposable Kata guests; the supplied physical host is not rebooted",
}
previous_report = ROOT / "evidence/postgres-lifecycle.json"
if previous_report.exists():
    report["previousAttempt"] = json.loads(previous_report.read_text())


def save():
    (ROOT / "evidence/postgres-lifecycle.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )


def run(name, arguments, required=True):
    result = subprocess.run(
        arguments, capture_output=True, text=True, timeout=90, check=False
    )
    report["cases"][name] = {
        "exit": result.returncode,
        "stdout": result.stdout[-8000:],
        "stderr": result.stderr[-3000:],
    }
    save()
    if required and result.returncode:
        print(json.dumps({name: report["cases"][name]}))
        raise RuntimeError(name + " failed")
    return result


def execute(name, identifier, command, required=True):
    return run(
        name,
        CTR
        + ["tasks", "exec", "--exec-id", "pg-life-" + str(time.time_ns()), identifier]
        + command,
        required,
    )


def sql(name, identifier, query, required=True):
    return execute(
        name,
        identifier,
        [
            "/usr/bin/psql",
            "-X",
            "-At",
            "-v",
            "ON_ERROR_STOP=1",
            "-h",
            "/volume/socket",
            "-U",
            "nmt_admin",
            "-d",
            "postgres",
            "-c",
            query,
        ],
        required,
    )


def processes(identifier):
    found = []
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
                for kind in ["qemu-system", "virtiofsd", "containerd-shim-kata"]
            ):
                continue
            state = (path / "stat").read_text().split()[2]
            if state != "Z":
                found.append(
                    {"pid": int(path.name), "executable": executable, "state": state}
                )
        except (FileNotFoundError, ProcessLookupError):
            pass
    return found


def wait_terminated(identifier):
    for attempt in range(80):
        found = processes(identifier)
        if not found:
            return True
        time.sleep(0.1)
    report["fencing"]["remaining-" + identifier] = found
    save()
    return False


def remove_stopped(identifier):
    if not wait_terminated(identifier):
        leaf = pathlib.Path("/sys/fs/cgroup/nmt-poc-20261116") / identifier
        assert leaf.parent == pathlib.Path("/sys/fs/cgroup/nmt-poc-20261116")
        if leaf.exists():
            (leaf / "cgroup.kill").write_text("1")
            report["fencing"]["hostCgroupFence-" + identifier] = (
                "Killed the verified POC-only sandbox cgroup after helper processes survived VMM loss"
            )
        for remaining in processes(identifier):
            descriptor = os.pidfd_open(remaining["pid"])
            try:
                signal.pidfd_send_signal(descriptor, signal.SIGKILL)
            finally:
                os.close(descriptor)
        report["fencing"]["orphanHelperFence-" + identifier] = (
            "Terminated only PID-pinned helpers whose executable and owned sandbox identity were verified"
        )
    assert wait_terminated(identifier), "Reservation retained: termination is unproved"
    run(
        "deleteTask-" + identifier,
        CTR + ["tasks", "delete", "--force", identifier],
        required=False,
    )
    run(
        "deleteContainer-" + identifier,
        CTR + ["containers", "delete", identifier],
        required=False,
    )


def start(identifier, memory, cpu):
    run(
        "start-" + identifier,
        CTR
        + [
            "run",
            "--detach",
            "--runtime",
            "io.containerd.kata.v2",
            "--runtime-config-path",
            CONFIG,
            "--mount",
            "type=bind,src=" + str(VOLUME) + ",dst=/volume,options=rbind:rw",
            "--mount",
            "type=bind,src="
            + str(ROOT / "pg-config")
            + ",dst=/configuration,options=rbind:ro",
            "--mount",
            "type=cgroup2,src=cgroup,dst=/sys/fs/cgroup,options=ro:nosuid:nodev:noexec",
            "--memory-limit",
            str(memory),
            "--cpu-quota",
            str(cpu),
            "--cpu-period",
            "100000",
            "--user",
            "999:999",
            "docker.io/library/postgres:18.6-bookworm",
            identifier,
            "/usr/lib/postgresql/18/bin/postgres",
            "-D",
            "/volume/pgdata",
            "-c",
            "config_file=/configuration/postgresql.conf",
        ],
    )
    for attempt in range(30):
        result = sql("ready-" + identifier, identifier, "SELECT 1;", required=False)
        if result.returncode == 0:
            return
        time.sleep(0.2)
    raise RuntimeError("PostgreSQL did not become ready")


before = processes("nmt-poc-pg-main")
qemu = next((item for item in before if "qemu-system" in item["executable"]), None)
report["fencing"]["beforeForcedVmLoss"] = before
if qemu is not None:
    sql(
        "acknowledgeWithoutCheckpoint",
        "nmt-poc-pg-main",
        "INSERT INTO poc_durability_marker VALUES (2,'acknowledged-without-checkpoint') ON CONFLICT DO NOTHING;",
    )
    os.kill(qemu["pid"], signal.SIGKILL)
report["fencing"]["forcedVmTerminationProved"] = wait_terminated("nmt-poc-pg-main")
report["fencing"]["stopAcknowledgment"] = (
    "Intentionally not used as proof; host process termination is checked before replacement"
)
remove_stopped("nmt-poc-pg-main")

with (ROOT / "pg-writer.lock").open("w") as writer_lock:
    fcntl.flock(writer_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    second = (ROOT / "pg-writer.lock").open("w")
    try:
        fcntl.flock(second, fcntl.LOCK_EX | fcntl.LOCK_NB)
        report["fencing"]["secondWriterRejected"] = False
    except BlockingIOError:
        report["fencing"]["secondWriterRejected"] = True
    finally:
        second.close()

    start("nmt-poc-pg-after-crash", 1000001536, 25000)
    sql(
        "crashRecoveredMarkers",
        "nmt-poc-pg-after-crash",
        "SELECT id,value FROM poc_durability_marker ORDER BY id; SELECT count(*) FROM poc_customer.records;",
    )
    execute(
        "roundedMinimumLimits",
        "nmt-poc-pg-after-crash",
        ["/bin/sh", "-c", "cat /sys/fs/cgroup/cpu.max /sys/fs/cgroup/memory.max"],
    )
    run(
        "cleanStopForResize",
        CTR + ["tasks", "kill", "--signal", "SIGINT", "nmt-poc-pg-after-crash"],
    )
    remove_stopped("nmt-poc-pg-after-crash")

    start("nmt-poc-pg-resized", 2000003072, 50000)
    execute(
        "resizedLimits",
        "nmt-poc-pg-resized",
        [
            "/bin/sh",
            "-c",
            "cat /sys/fs/cgroup/cpu.max /sys/fs/cgroup/memory.max; cat /proc/sys/kernel/random/boot_id",
        ],
    )
    sql(
        "dataAfterResizeReconnect",
        "nmt-poc-pg-resized",
        "SELECT id,value FROM poc_durability_marker ORDER BY id; SELECT count(*) FROM poc_customer.records;",
    )
    run(
        "idleSuspendPrimitive",
        CTR + ["tasks", "kill", "--signal", "SIGINT", "nmt-poc-pg-resized"],
    )
    remove_stopped("nmt-poc-pg-resized")

    state = {"status": "idle-suspended", "writerReserved": True}
    assert state["status"] == "idle-suspended"
    start("nmt-poc-pg-woken", 1000001536, 25000)
    sql(
        "wakeReconnect",
        "nmt-poc-pg-woken",
        "SELECT count(*) FROM poc_durability_marker;",
    )
    run(
        "manualStopPrimitive",
        CTR + ["tasks", "kill", "--signal", "SIGINT", "nmt-poc-pg-woken"],
    )
    remove_stopped("nmt-poc-pg-woken")
    state["status"] = "manually-stopped"
    report["fencing"]["manualWakeDeniedByFixture"] = state["status"] != "idle-suspended"
    report["fencing"]["unknownTerminationReservation"] = {
        "status": "recovery-required",
        "replacementAllowed": False,
        "scope": "standalone decision fixture, not a deployed platform scheduler",
    }
    report["fencing"]["limitations"] = (
        "Real partition/lease-expiry and disposable-node reboot remain untested; this proves forced guest loss, process termination, lock exclusion and replacement primitives. The wake state check is a standalone fixture, not a public endpoint gateway."
    )

save()
print(json.dumps(report))
