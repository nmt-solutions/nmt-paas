"""Pinned host transport and a separate, administrator-only Kata rehearsal."""
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import stat
import struct
import subprocess
import tempfile
import time
import uuid


ROOT = Path("/var/lib/nmt/capacity/bridge")
SSH = [
    "/usr/bin/ssh", "-F", "/dev/null", "-T", "-o", "BatchMode=yes",
    "-o", "IdentitiesOnly=yes", "-o", "ClearAllForwardings=yes",
    "-o", "UserKnownHostsFile=/etc/nmt/bridge_known_hosts",
    "-o", "GlobalKnownHostsFile=/dev/null", "-o", "StrictHostKeyChecking=yes",
    "-o", "ConnectTimeout=5", "-o", "ServerAliveInterval=10",
    "-o", "ServerAliveCountMax=2", "-i", "/etc/nmt/bridge_ed25519",
    "-p", "18322", "nmt-bridge@127.0.0.1",
]


def require(allowed):
    if not allowed:
        raise ValueError("Build handoff refused")


def send(stream, message):
    encoded = json.dumps(message, separators=(",", ":")).encode()
    require(0 < len(encoded) <= 8192)
    stream.write(struct.pack(">I", len(encoded)))
    stream.write(encoded)
    stream.flush()


def receive(stream):
    length, = struct.unpack(">I", stream.read(4))
    require(0 < length <= 8192)
    return json.loads(stream.read(length))


def transfer_bytes(source, dest, length):
    while length:
        data = source.read(min(length, 65536))
        require(data)
        dest.write(data)
        length -= len(data)


def receive_inputs(stream, work):
    remaining = 260 * 1024 * 1024
    for _ in range(100100):
        item = receive(stream)
        if item == {"done": True}:
            require((work / "secrets/NMT_CANARY").is_file())
            require((work / "context/Dockerfile").is_file())
            return
        parts = item["name"].split("/")
        size = item["size"]
        require(2 <= len(parts) <= 130 and parts[0] in ("context", "secrets"))
        require(all(part not in ("", ".", "..") for part in parts))
        require(type(size) is int and 0 <= size <= remaining)
        if parts[0] == "secrets":
            require(len(parts) == 2 and re.fullmatch("[A-Za-z_][A-Za-z0-9_]{0,127}", parts[1]))
            require(0 < size <= 65536 and not item["executable"])
        remaining -= size
        target = work.joinpath(*parts)
        target.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
        with target.open("xb") as out:
            transfer_bytes(stream, out, size)
            os.fchown(out.fileno(), 1000, 1000)
            os.fchmod(out.fileno(), 0o500 if item["executable"] else 0o400)
    raise ValueError("Too many build inputs")


def send_output(stream, root, maximum):
    # The provisioner must first exclude all writers and remount this
    # execution's private scratch volume read-only.
    require(os.statvfs(root).f_flag & os.ST_RDONLY)
    device = root.stat().st_dev
    remaining = maximum
    count = 0

    def visit(path):
        nonlocal remaining, count
        count += 1
        require(count <= 100000)
        info = path.lstat()
        require(info.st_dev == device)
        if stat.S_ISDIR(info.st_mode):
            for entry in path.iterdir():
                visit(entry)
            return
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
        remaining -= info.st_size
        require(remaining >= 0)
        with path.open("rb") as source:
            send(stream, {"name": path.relative_to(root).as_posix(), "size": info.st_size})
            transfer_bytes(source, stream, info.st_size)

    visit(root / "export.oci")
    visit(root / "cache")
    send(stream, {"done": True})


def handoff(work, scope, solve):
    require(scope["action"] == "start" and scope["workload"] == "build")
    require(work.parent == ROOT and work.resolve(strict=True) == work)
    with subprocess.Popen(SSH, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as channel:
        try:
            send(channel.stdin, scope)
            receive_inputs(channel.stdout, work)
            for name in ("context", "secrets"):
                subprocess.run(["mount", "-o", "remount,ro,nosuid,nodev,noexec",
                                work / name], check=True)
            solve(work)
            send_output(channel.stdin, work / "data", 280 * 1024 * 1024)
            return receive(channel.stdout)["receipt"]
        finally:
            channel.terminate()


def run(*args):
    subprocess.run(args, check=True, timeout=20)


def rehearse():
    require(os.geteuid() == 0)
    run("mountpoint", "-q", ROOT.parent)
    run("findmnt", "-n", "-M", ROOT.parent, "-O", "nosuid,nodev,prjquota", "-t", "ext4")
    require(ROOT.stat().st_uid == 0 and ROOT.stat().st_mode & 0o077 == 0)
    require(ROOT.resolve(strict=True) == ROOT)
    scope = {
        "action": "start", "workload": "build", "executionId": str(uuid.uuid4()),
        "release": {"archiveLimit": 120000000, "unpackedLimit": 1000000000},
        "expiresAt": int(time.time() * 1000) + 260000,
    }
    scope["leaseExpiresAt"] = scope["expiresAt"]
    solve = runpy.run_path("/opt/nmt/build/build-guest.py")["solve"]
    work = Path(tempfile.mkdtemp(dir=ROOT, prefix="check-"))
    mounts = []
    try:
        for name, size in (("context", "256m"), ("secrets", "4m")):
            path = work / name
            path.mkdir()
            run("mount", "-t", "tmpfs", "-o",
                "mode=0700,uid=1000,gid=1000,nodev,nosuid,noexec,size=" + size, "tmpfs", path)
            mounts.append(path)
        disk = work / "disk"
        data = work / "data"
        data.mkdir()
        run("fallocate", "-l", "2000000000", disk)
        run("mkfs.ext4", "-q", "-F", "-m", "0", "-E", "nodiscard", disk)
        run("mount", "-o", "loop,nosuid,nodev", disk, data)
        mounts.append(data)
        os.chown(data, 1000, 1000)
        data.chmod(0o700)
        result = handoff(work, scope, solve)
        require(result["executionId"] == scope["executionId"] and result["checked"] is True)
        print("Private Kata build, sealed transfer and offline scan verified.")
    finally:
        for path in reversed(mounts):
            run("umount", path)
        # Never walk a residual guest mount or clean unrelated directories.
        if work.parent == ROOT and not any(path.is_mount() for path in mounts):
            shutil.rmtree(work)


if __name__ == "__main__":
    rehearse()
