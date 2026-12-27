"""Run only through the pinned SSH release session. Never partition or format disks."""
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import platform
import re
import select
import shutil
import socket
import ssl
import stat
import subprocess
import sys
import tempfile
import time

ROOT = Path("/opt/nmt")
CURRENT = ROOT / "current"
CAPACITY = Path("/var/lib/nmt/capacity")
CONFIG = Path("/etc/nmt")
UNITS = Path("/etc/systemd/system")
ROOT_UID = 0
WORKLOAD_TUNNEL = "nmt-workload-tunnel.service"
CLOUDFLARED_SHA = "758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2"
BUNDLE = {
    "runtime-versions": "/etc/nmt/runtime-versions",
    "containerd.toml": "/etc/containerd/config.toml",
    "configuration.toml": "/etc/kata-containers/configuration.toml",
    "containerd": "/usr/local/bin/containerd",
    "containerd-shim-kata-v2": "/opt/nmt/bundle/containerd-shim-kata-v2",
    "qemu-system-x86_64": "/opt/kata/bin/qemu-system-x86_64",
    "vmlinux.container": "/opt/kata/share/kata-containers/vmlinux.container",
    "kata-containers.img": "/opt/nmt/bundle/kata-containers.img",
    "buildkitd": "/opt/nmt/bundle/buildkitd",
    "node": "/opt/nmt/bundle/node",
    "postgres": "/opt/nmt/bundle/postgres",
}
LINKS = {
    **BUNDLE,
    "nmt-check": "/opt/nmt/bundle/nmt-check",
    "nmt-build": "/opt/nmt/bundle/nmt-build",
    "ctr": "/usr/local/bin/ctr",
    "execution-containerd.toml": "/etc/nmt/execution-containerd.toml",
    "executions.json": "/etc/nmt/executions.json",
    "preflight.json": "/etc/nmt/preflight.json",
}
SERVICES = {
    "containerd": "/usr/local/bin/containerd --config /etc/containerd/config.toml",
    "canary": "/opt/nmt/current/nmt-canary",
    "provisioner": "/opt/nmt/current/nmt-provisioner",
    "broker": "/opt/nmt/current/node-manager release-broker",
    "manager": "/opt/nmt/current/node-manager production",
    "recovery": "/opt/nmt/recovery/node /opt/nmt/recovery/worker.cjs",
}


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def run(*args, timeout=120):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE, timeout=timeout,
                          text=True, stdin=subprocess.DEVNULL).stdout.strip()


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def private_dir(path):
    path.mkdir(mode=0o700, exist_ok=True)
    meta = path.lstat()
    require(stat.S_ISDIR(meta.st_mode) and meta.st_uid == 0 and
            meta.st_mode & 0o077 == 0, "Expected private root directory " + str(path))


def check_volume(uuid):
    require(re.fullmatch(r"[0-9a-f-]{36}", uuid), "Invalid storage identity")
    mount = run("findmnt", "-nr", "-M", str(CAPACITY), "-o", "UUID,FSTYPE,OPTIONS")
    found, fs, options = mount.split()
    require(found == uuid and fs == "ext4" and
            CAPACITY.stat().st_dev != CAPACITY.parent.stat().st_dev and
            {"rw", "nodev", "nosuid", "prjquota"} <= set(options.split(",")),
            "Wrong capacity volume or mount options")
    require(run("findmnt", "-snr", "-M", str(CAPACITY), "-o", "SOURCE") == "UUID=" + uuid,
            "Expected a persistent mount by UUID")
    private_dir(CAPACITY)


def prerequisites():
    private_dir(CAPACITY / "checks")
    packages = {
        "curl": "curl", "mkfs.ext4": "e2fsprogs", "losetup": "util-linux",
        "setquota": "quota", "mount": "mount", "systemd-run": "systemd",
    }
    missing = sorted({pkg for binary, pkg in packages.items() if not shutil.which(binary)})
    if missing:
        run("apt-get", "update", timeout=600)
        run("apt-get", "install", "--no-install-recommends", "--no-remove", "-y",
            *missing, timeout=600)
    require(all(shutil.which(binary) for binary in packages), "Missing Linux prerequisites")
    for path in [ROOT, ROOT / "releases"]:
        path.mkdir(mode=0o755, exist_ok=True)
        meta = path.lstat()
        require(stat.S_ISDIR(meta.st_mode) and meta.st_uid == 0 and
                meta.st_mode & 0o022 == 0, "Unsafe release directory")
    private_dir(CONFIG)
    private_dir(Path("/run/nmt"))
    rule = Path("/etc/tmpfiles.d/nmt.conf")
    if not rule.exists():
        with rule.open("x") as stream:
            stream.write("d /run/nmt 0700 root root -\n")
    run("systemd-tmpfiles", "--create", str(rule))


def service(name, executable, previous, uuid):
    after = "network-online.target"
    extra = ""
    if name == "containerd":
        # Only the boot canary runs on this daemon. Customer executions use
        # separate private daemons and their own measured service limits.
        extra = "\n".join([
            "Environment=PATH=/opt/nmt/bundle:/usr/local/bin:/usr/sbin:/usr/bin",
            "PrivateNetwork=yes", "ProtectControlGroups=private",
            "Delegate=yes", "DelegateSubgroup=control",
            "MemoryMax=1329741824", "MemorySwapMax=0", "TasksMax=128",
            "LimitNOFILE=1024", "CPUQuota=75%", "CPUQuotaPeriodSec=100ms",
        ])
    if previous:
        after += " nmt-production-" + previous + ".service"
    if name == "manager":
        extra = "EnvironmentFile=/etc/nmt/manager.env"
    if name == "broker":
        # A stopped Unix listener can leave its pathname behind.
        extra = "ExecStartPre=-/usr/bin/unlink -- /run/nmt/release-broker.sock"
    if name == "recovery":
        extra = "\n".join([
            "DynamicUser=yes", "RuntimeDirectory=nmt-recovery", "PrivateTmp=yes",
            "ProtectHome=yes", "ProtectSystem=strict", "NoNewPrivileges=yes",
            "EnvironmentFile=/etc/nmt/recovery.env",
        ])
    dependency = "Requires=nmt-production-containerd.service" if name == "canary" else ""
    return f"""[Unit]
Description=NMT production {name}
After={after}
{dependency}
RequiresMountsFor=/var/lib/nmt/capacity
ConditionPathIsMountPoint=/var/lib/nmt/capacity

[Service]
Type=exec
UMask=0077
ExecStartPre=/usr/bin/findmnt -n -M /var/lib/nmt/capacity -S UUID={uuid} -t ext4 -O rw,nodev,nosuid,prjquota
{extra}
ExecStart={executable}
Restart=on-failure
RestartSec=5
TimeoutStopSec=45

[Install]
WantedBy=multi-user.target
"""


def unit_name(name):
    return "nmt-production-" + name + ".service"


RUNTIME_FILES = (set(LINKS) - {"nmt-check", "nmt-build"}) | {
    "nmt-canary", WORKLOAD_TUNNEL, "nmt-provisioner",
}


def reviewed_runtime(pin):
    # Only an immutable digest travels from the runner. Never accept a path
    # from a workflow or stand in the unapproved inventory for a manifest.
    require(re.fullmatch(r"[a-f0-9]{64}", pin), "Invalid runtime pin")
    directory = ROOT / "runtime" / pin
    manifest = directory / "manifest.json"
    require(not directory.is_symlink() and manifest.is_file() and not manifest.is_symlink(),
            "Install the approved runtime manifest on the host")
    contents = manifest.read_bytes()
    require(hashlib.sha256(contents).hexdigest() == pin, "Unreviewed runtime manifest")
    pins = json.loads(contents)
    require(set(pins) == RUNTIME_FILES, "Incomplete runtime manifest")
    for name, digest in pins.items():
        path = directory / name
        require(path.is_file() and not path.is_symlink() and sha(path) == digest,
                "Invalid runtime artifact " + name)
    return directory, pins


def stage(source, files, version, uuid, runtime=None):
    final = ROOT / "releases" / version
    previous = None
    units = {}
    for name, command in SERVICES.items():
        unit = unit_name(name)
        units[unit] = service(name, command, previous, uuid).encode()
        files[unit] = hashlib.sha256(units[unit]).hexdigest()
        previous = name
    if final.exists():
        require(not final.is_symlink() and all(sha(final / name) == pin
                for name, pin in files.items()), "Previously installed candidate changed")
        return final
    scratch = Path(tempfile.mkdtemp(dir=final.parent))
    try:
        for name, pin in files.items():
            require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", name), "Invalid artifact name")
            path = (runtime if runtime and name in RUNTIME_FILES else source) / name
            dest = scratch / name
            if name in units:
                dest.write_bytes(units[name])
            else:
                require(stat.S_ISREG(path.lstat().st_mode), "Invalid artifact")
                shutil.copyfile(path, dest)
            require(sha(dest) == pin, "Artifact checksum mismatch " + name)
            dest.chmod(0o600 if name.endswith((".toml", ".json", ".service")) else 0o700)
        (scratch / "volume").write_text(uuid)
        (scratch / "SHA256SUMS").write_text("".join(
            pin + "  " + name + "\n" for name, pin in files.items()))
        scratch.rename(final)
    finally:
        if scratch.exists():
            shutil.rmtree(scratch)
    return final


def verify_workload_tunnel(runtime):
    # The private connector has its own lifecycle. A release must neither
    # launch a second connector nor interrupt the first one on rollback.
    unit = UNITS / WORKLOAD_TUNNEL
    binary = ROOT / "tools/cloudflared"
    token = CONFIG / "workload-tunnel.token"
    for path in (unit, binary, token):
        meta = path.lstat()
        require(stat.S_ISREG(meta.st_mode) and meta.st_uid == ROOT_UID and
                not meta.st_mode & 0o022 and meta.st_size > 0,
                "Untrusted workload tunnel file " + path.name)
    require(stat.S_IMODE(token.stat().st_mode) == 0o600, "Protect the workload tunnel token")
    require(sha(unit) == sha(runtime / WORKLOAD_TUNNEL), "Workload tunnel unit changed")
    require(sha(binary) == CLOUDFLARED_SHA, "Workload tunnel binary changed")
    expected = {
        "ActiveState": "active", "SubState": "running", "UnitFileState": "enabled",
        "DropInPaths": "", "NeedDaemonReload": "no", "FragmentPath": str(unit),
    }
    fields = ",".join([*expected, "MainPID"])
    output = run("systemctl", "show", WORKLOAD_TUNNEL, "--property=" + fields)
    status = dict(line.split("=", 1) for line in output.splitlines())
    pid = status.pop("MainPID", "")
    require(status == expected and pid.isdecimal() and int(pid) > 1 and
            (Path("/proc") / pid / "exe").samefile(binary),
            "Check the running workload tunnel service")
    ready = run("curl", "--disable", "--noproxy", "*", "-fsS", "--max-time", "3",
                "http://127.0.0.1:21982/ready")
    data = json.loads(ready)
    require(data.get("status") == 200 and type(data.get("readyConnections")) is int
            and data["readyConnections"] > 0, "No active workload tunnel connections")


def verify_private_peer(runtime):
    # Use only the locally provisioned address. Never dial an endpoint
    # supplied by an upload before migrations.
    folder = CONFIG / "private-peer"
    if not os.path.lexists(folder):
        return
    address = ipaddress.ip_address((folder / "peer").read_text().strip())
    require(address.is_private and not address.is_loopback and not address.is_unspecified,
            "Expected a private management peer")
    identity = json.loads((runtime / "preflight.json").read_text())
    endpoint = f"[{address}]:443" if address.version == 6 else f"{address}:443"
    require(identity["networkPeer"] == endpoint, "Private peer address changed")
    pem = (folder / "peer.crt").read_text()
    require(pem.count("-----BEGIN CERTIFICATE-----") == 1, "Expected one peer certificate")
    pinned = ssl.PEM_cert_to_DER_cert(pem)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.minimum_version = ssl.TLSVersion.TLSv1_3
    context.load_verify_locations(cadata=pem)
    try:
        with socket.create_connection((str(address), 443), timeout=3) as stream:
            with context.wrap_socket(stream, server_hostname=str(address)) as peer:
                require(peer.getpeercert(binary_form=True) == pinned, "Private peer changed")
    except OSError as exc:
        raise RuntimeError("Check the private management peer TLS connection") from exc


def verify_review(candidate, runtime=None):
    runtime = runtime or candidate
    approval = json.loads((runtime / "executions.json").read_text())
    lines = "".join(sha(runtime / name) + "  " + path + "\n"
                    for name, path in BUNDLE.items())
    require(approval["bundleDigest"] == hashlib.sha256(lines.encode()).hexdigest(),
            "Runtime inventory differs from the approved bundle")
    for key, name in {"probeDigest": "nmt-check", "ctrDigest": "ctr",
                      "configDigest": "execution-containerd.toml",
                      "releaseBrokerDigest": "node-manager",
                      "provisionerDigest": "nmt-provisioner"}.items():
        folder = runtime if name in RUNTIME_FILES else candidate
        require(approval[key] == sha(folder / name), "Independent approval required for " + name)
    require(approval["profiles"] and Path("/dev/kvm").is_char_device(),
            "Measured hardware and KVM required")
    require(platform.release() == "7.0.0-48-generic" and
            "Ubuntu 26.04.1 LTS" in Path("/etc/os-release").read_text(),
            "Host differs from the reviewed baseline")
    for name in ["manager.env", "recovery.env"]:
        meta = (CONFIG / name).lstat()
        require(stat.S_ISREG(meta.st_mode) and meta.st_uid == 0 and
                meta.st_mode & 0o077 == 0 and meta.st_size, "Invalid service credentials")
    require((runtime / "node").is_file(), "Missing Node runtime")
    verify_private_peer(runtime)


def atomic_link(target, path):
    temporary = path.with_name(".nmt-" + path.name)
    temporary.symlink_to(target)
    temporary.replace(path)


def install_links(candidate, previous, created):
    for name in SERVICES:
        unit = unit_name(name)
        path = UNITS / unit
        if path.exists() or path.is_symlink():
            require(previous and not path.is_symlink() and sha(path) == sha(previous / unit),
                    "Unmanaged or changed system service " + unit)
        else:
            created.append(path)
    for name, location in LINKS.items():
        path = Path(location)
        if path.is_symlink() and path.readlink() == CURRENT / name:
            continue
        if path.exists() or path.is_symlink():
            # An independently installed runtime is never overwritten.
            require(path.is_file() and sha(path) == sha(candidate / name) and
                    path.stat().st_uid == 0 and path.stat().st_mode & 0o022 == 0,
                    "Unmanaged path differs " + str(path))
            continue
        path.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
        path.symlink_to(CURRENT / name)
        created.append(path)


def switch(candidate):
    # DynamicUser cannot traverse the root-only release or its credentials.
    public = ROOT / "recovery"
    public.mkdir(mode=0o755, exist_ok=True)
    public.chmod(0o755)
    for name in ["node", "worker.cjs"]:
        temp = public / (name + ".next")
        shutil.copyfile(candidate / name, temp)
        temp.chmod(0o755 if name == "node" else 0o644)
        temp.replace(public / name)
    atomic_link(candidate, CURRENT)
    for name in SERVICES:
        unit = unit_name(name)
        temporary = UNITS / (unit + ".next")
        shutil.copyfile(candidate / unit, temporary)
        temporary.chmod(0o644)
        temporary.replace(UNITS / unit)
    run("systemctl", "daemon-reload")
    for name in SERVICES:
        run("systemctl", "enable", "--now", unit_name(name))


def stop():
    for name in reversed(SERVICES):
        if (UNITS / unit_name(name)).exists():
            run("systemctl", "stop", unit_name(name))


def healthy(candidate):
    for _ in range(30):
        try:
            pid = run("systemctl", "show", unit_name("recovery"), "-p", "MainPID", "--value")
            ready = Path("/run/nmt-recovery/ready").read_text()
            if pid != "0" and ready == pid:
                run("curl", "--noproxy", "*", "-fsS", "--max-time", "3",
                    "http://127.0.0.1:18082/api/v1/health")
                for name in SERVICES:
                    run("systemctl", "is-active", "--quiet", unit_name(name))
                verify_workload_tunnel(candidate)
                run(str(candidate / "node-manager"), "check-host", timeout=40)
                return
        except (FileNotFoundError, subprocess.CalledProcessError):
            pass
        time.sleep(2)
    raise RuntimeError("Production services did not pass health checks")


def handshake(marker, expected):
    print(marker, flush=True)
    require(select.select([sys.stdin], [], [], 1200)[0] and
            sys.stdin.readline().strip() == expected, "Release interrupted")


def activate(candidate):
    previous = CURRENT.resolve(strict=True) if CURRENT.is_symlink() else None
    require(not CURRENT.exists() or previous and previous.parent == ROOT / "releases",
            "Unexpected active release")
    if previous == candidate:
        healthy(candidate)
        handshake("HEALTHY", "COMMIT")
        return
    if not previous:
        require(not Path("/run/nmt/release-broker.sock").exists(),
                "An unmanaged broker is already installed")
    require(not any(Path("/run/nmt").glob("????????-????-????-????-????????????.sock"))
            and not run("systemctl", "list-units", "--no-legend", "nmt-check-*.service"),
            "Drain active workload executions before switching releases")
    created = []
    switching = False
    try:
        install_links(candidate, previous, created)
        switching = True
        if previous:
            stop()
        switch(candidate)
        healthy(candidate)
        handshake("HEALTHY", "COMMIT")
    except BaseException:
        if CURRENT.is_symlink() and CURRENT.resolve() == candidate:
            stop()
            if not previous:
                for name in SERVICES:
                    if (UNITS / unit_name(name)).exists():
                        run("systemctl", "disable", unit_name(name))
                CURRENT.unlink()
        for path in reversed(created):
            path.unlink(missing_ok=True)
        if previous and switching:
            switch(previous)
            healthy(previous)
        elif switching:
            run("systemctl", "daemon-reload")
        print("ROLLED_BACK", flush=True)
        raise


def release(request):
    require(os.geteuid() == 0 and platform.machine() == "x86_64" and
            platform.system() == "Linux" and Path("/run/systemd/system").is_dir(),
            "Expected a Linux amd64 systemd host")
    os.umask(0o077)
    lock = Path("/run/nmt-production.lock").open("a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    check_volume(request["uuid"])
    version = request["version"]
    require(re.fullmatch(r"[a-f0-9]{32}", version), "Invalid release id")
    require(request["mode"] in ("prepare", "release"), "Unexpected release mode")
    runtime = None
    if request["mode"] == "release":
        # Hold the host lock while the approved migration transaction runs.
        # EOF, a conflict or a timeout exits before configuring any service.
        if request.get("hostRuntime"):
            runtime, pins = reviewed_runtime(request["hostRuntime"])
            require(not RUNTIME_FILES.intersection(request["files"]), "Duplicate runtime inputs")
            request["files"].update(pins)
        verify_review(Path(request["source"]), runtime)
        handshake("REVIEWED", "CHECK_TUNNEL")
        verify_workload_tunnel(runtime or Path(request["source"]))
        handshake("READY", "INSTALL")
        check_volume(request["uuid"])
    prerequisites()
    candidate = stage(Path(request["source"]), request["files"], version, request["uuid"], runtime)
    print("INSTALLED " + version, flush=True)
    if request["mode"] == "prepare":
        result = subprocess.run([str(candidate / "node-manager"), "check-host"],
                                timeout=40, stdin=subprocess.DEVNULL)
        require(result.returncode in (0, 1), "Host diagnostic failed")
        print("PREPARED", flush=True)
        return
    verify_review(candidate)
    verify_workload_tunnel(candidate)
    handshake("STAGED", "ACTIVATE")
    check_volume(request["uuid"])
    activate(candidate)
    print("COMMITTED", flush=True)


def validate_runner_request(request, user_id):
    # The release account may only invoke this installed file with no script
    # arguments. Never accept a script, environment or destination path.
    require(set(request) == {"mode", "source", "version", "uuid", "files", "hostRuntime"}
            and request["mode"] == "release", "Invalid release operation")
    approved = (CONFIG / "runtime.digest").read_text().strip()
    require(re.fullmatch(r"[a-f0-9]{64}", approved) and request["hostRuntime"] == approved,
            "Review and pin the installed runtime before activation")
    require(re.fullmatch(r"/tmp/nmt-release-[0-9a-f-]{36}", request["source"]),
            "Invalid upload directory")
    source = Path(request["source"])
    meta = source.lstat()
    require(stat.S_ISDIR(meta.st_mode) and meta.st_uid == user_id and
            meta.st_mode & 0o077 == 0, "Untrusted upload directory")
    files = request["files"]
    require(set(files) == {"node-manager", "nmt-build", "nmt-check", "node-manager.test",
                           "nmt-build.test", "worker.cjs"}, "Unexpected uploaded artifact")
    for name, digest in files.items():
        path = source / name
        info = path.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_uid == user_id and
                0 < info.st_size < 256 * 1024 ** 2 and sha(path) == digest,
                "Unverified upload " + name)


if __name__ == "__main__" and sys.argv[0] != "-c":
    require(len(sys.argv) == 1 and os.getenv("SUDO_USER") == "nmt-release",
            "Expected the dedicated release account")
    job = json.loads(sys.stdin.readline(8192))
    validate_runner_request(job, int(os.environ["SUDO_UID"]))
    release(job)
