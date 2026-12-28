import fcntl
import json
import select
import socket
import subprocess
import sys
import threading
import time

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host")
from runtime_helpers import CONFIG, CTR, ROOT, command, remove_container

VOLUME = ROOT / "pg-volume"
IDENTIFIER = "nmt-poc-pg-gateway"
BRIDGE = "npgbr0"
NAMESPACE = "npoc-pg"
report = {
    "cases": {},
    "starts": 0,
    "gateway": "loopback-only standalone PostgreSQL wire proxy, stable port across guest stop/wake",
}
state = {"value": "idle-suspended", "memory": 1000001536, "quota": 25000}
state_lock = threading.Lock()
stopped = threading.Event()


def save():
    (ROOT / "evidence/postgres-gateway.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )


def run(name, arguments, required=True):
    result = command(arguments)
    report["cases"][name] = result
    save()
    if required and result["exit"]:
        raise RuntimeError(name + " failed")
    return result


def execute(name, arguments, required=True):
    return run(
        name,
        CTR
        + [
            "tasks",
            "exec",
            "--exec-id",
            "pg-gateway-" + str(time.time_ns()),
            IDENTIFIER,
        ]
        + arguments,
        required,
    )


def prepare_peer():
    command(["ip", "netns", "delete", NAMESPACE])
    command(["ip", "link", "delete", "npg-host"])
    run("namespace", ["ip", "netns", "add", NAMESPACE])
    run(
        "veth",
        ["ip", "link", "add", "npg-host", "type", "veth", "peer", "name", "npg-guest"],
    )
    run("attach", ["ip", "link", "set", "npg-host", "master", BRIDGE])
    run("hostPortUp", ["ip", "link", "set", "npg-host", "up"])
    run("movePeer", ["ip", "link", "set", "npg-guest", "netns", NAMESPACE])
    run(
        "peerAddress",
        ["ip", "-n", NAMESPACE, "addr", "add", "172.31.241.2/29", "dev", "npg-guest"],
    )
    run("peerUp", ["ip", "-n", NAMESPACE, "link", "set", "npg-guest", "up"])
    run("loopback", ["ip", "-n", NAMESPACE, "link", "set", "lo", "up"])


def start_guest():
    prepare_peer()
    run(
        "start-" + str(report["starts"]),
        CTR
        + [
            "run",
            "--detach",
            "--runtime",
            "io.containerd.kata.v2",
            "--runtime-config-path",
            CONFIG,
            "--with-ns",
            "network:/var/run/netns/" + NAMESPACE,
            "--mount",
            "type=bind,src=" + str(VOLUME) + ",dst=/volume,options=rbind:rw",
            "--mount",
            "type=bind,src="
            + str(ROOT / "pg-gateway-config")
            + ",dst=/configuration,options=rbind:ro",
            "--mount",
            "type=cgroup2,src=cgroup,dst=/sys/fs/cgroup,options=ro:nosuid:nodev:noexec",
            "--memory-limit",
            str(state["memory"]),
            "--cpu-quota",
            str(state["quota"]),
            "--cpu-period",
            "100000",
            "--user",
            "999:999",
            "docker.io/library/postgres:18.6-bookworm",
            IDENTIFIER,
            "/usr/lib/postgresql/18/bin/postgres",
            "-D",
            "/volume/pgdata",
            "-c",
            "config_file=/configuration/postgresql.conf",
        ],
    )
    report["starts"] += 1
    for attempt in range(40):
        ready = execute(
            "ready",
            [
                "/usr/lib/postgresql/18/bin/pg_isready",
                "-h",
                "/volume/socket",
                "-U",
                "nmt_admin",
            ],
            required=False,
        )
        if ready["exit"] == 0:
            return
        time.sleep(0.2)
    raise RuntimeError("Database did not become ready")


def proxy(client):
    upstream = None
    try:
        with state_lock:
            if state["value"] == "idle-suspended":
                start_guest()
                state["value"] = "running"
            elif state["value"] != "running":
                payload = b"SFATAL\0C57P03\0MEndpoint is deliberately stopped\0\0"
                client.sendall(b"E" + (len(payload) + 4).to_bytes(4, "big") + payload)
                return
        upstream = socket.create_connection(("172.31.241.2", 5432), timeout=5)
        client.settimeout(30)
        upstream.settimeout(30)
        while not stopped.is_set():
            readable, _, _ = select.select([client, upstream], [], [], 1)
            for source in readable:
                data = source.recv(65536)
                if not data:
                    return
                (upstream if source is client else client).sendall(data)
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        report["lastProxyErrorType"] = type(error).__name__
    finally:
        client.close()
        if upstream is not None:
            upstream.close()


def serve(listener):
    listener.settimeout(0.25)
    while not stopped.is_set():
        try:
            client, _ = listener.accept()
            threading.Thread(target=proxy, args=(client,), daemon=True).start()
        except TimeoutError:
            pass


client_root = ROOT / "mounts/pg-wire-client"
client_root.mkdir(exist_ok=True)
writer_lock = (ROOT / "pg-writer.lock").open("w")
fcntl.flock(writer_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
listener = socket.socket()

try:
    config = ROOT / "pg-gateway-config"
    config.mkdir(exist_ok=True)
    source = (
        (ROOT / "pg-config/postgresql.conf")
        .read_text()
        .replace("listen_addresses = '127.0.0.1'", "listen_addresses = '0.0.0.0'")
    )
    (config / "postgresql.conf").write_text(source)
    with (VOLUME / "pgdata/pg_hba.conf").open("a") as output:
        output.write("\nhost postgres poc_customer 172.31.241.1/32 scram-sha-256\n")
    run("createBridge", ["ip", "link", "add", BRIDGE, "type", "bridge"])
    run("bridgeAddress", ["ip", "addr", "add", "172.31.241.1/29", "dev", BRIDGE])
    run("bridgeUp", ["ip", "link", "set", BRIDGE, "up"])
    run(
        "mountClient",
        CTR
        + [
            "images",
            "mount",
            "--rw",
            "docker.io/library/postgres:18.6-bookworm",
            str(client_root),
        ],
    )
    password = (VOLUME / "poc/customer.pgpass").read_text().strip().rsplit(":", 1)[1]
    passfile = client_root / "client.pgpass"
    passfile.write_text("127.0.0.1:15432:postgres:poc_customer:" + password + "\n")
    passfile.chmod(0o600)
    del password
    listener.bind(("127.0.0.1", 15432))
    listener.listen(8)
    threading.Thread(target=serve, args=(listener,), daemon=True).start()
    client_command = [
        "chroot",
        str(client_root),
        "/usr/bin/env",
        "PGPASSFILE=/client.pgpass",
        "/usr/bin/psql",
        "host=127.0.0.1 port=15432 dbname=postgres user=poc_customer sslmode=disable connect_timeout=30",
        "-X",
        "-At",
        "-c",
        "SELECT count(*) FROM records;",
    ]
    run("firstConnectionWakes", client_command)
    run("secondConnectionReusesGuest", client_command)
    report["startsBeforeSuspend"] = report["starts"]
    run("idleStop", CTR + ["tasks", "kill", "--signal", "SIGINT", IDENTIFIER])
    remove_container(IDENTIFIER)
    state["value"] = "idle-suspended"
    state["memory"] = 8000000000
    state["quota"] = 200000
    report["largerProfileScope"] = (
        "8 GB / 2 CPU operator/paid-profile limit and SQL smoke; not Free-pool admission or a full 8 GB pressure test"
    )
    run("stableEndpointWakesLargerProfile", client_command)
    execute(
        "largerProfileLimits",
        ["/bin/sh", "-c", "cat /sys/fs/cgroup/cpu.max /sys/fs/cgroup/memory.max"],
    )
    run("manualStop", CTR + ["tasks", "kill", "--signal", "SIGINT", IDENTIFIER])
    remove_container(IDENTIFIER)
    state["value"] = "manually-stopped"
    run("manualHoldDoesNotWake", client_command, required=False)
    report["startsAfterManualHold"] = report["starts"]
finally:
    stopped.set()
    listener.close()
    report["cleanup"] = remove_container(IDENTIFIER)
    if (client_root / "client.pgpass").exists():
        (client_root / "client.pgpass").unlink()
    command(CTR + ["images", "unmount", str(client_root)])
    command(["ip", "netns", "delete", NAMESPACE])
    command(["ip", "link", "delete", "npg-host"])
    command(["ip", "link", "delete", BRIDGE])
    writer_lock.close()
    save()

print(json.dumps(report))
