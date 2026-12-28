"""Pinned host transport and a separate, administrator-only Kata rehearsal."""
import errno
import inspect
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
        # The service umask is 0077. Match the provisioner and make every
        # new context directory traversable by the guest build user.
        parent = work / parts[0]
        for part in parts[1:-1]:
            parent = parent / part
            try:
                parent.mkdir(mode=0o755)
            except FileExistsError:
                require(stat.S_ISDIR(parent.lstat().st_mode))
            else:
                parent.chmod(0o755)
        target = parent / parts[-1]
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


def check_scratch_limit(fd, requested, rounded, block):
    os.posix_fallocate(fd, 0, requested)
    try:
        os.posix_fallocate(fd, rounded, block)
    except OSError as error:
        if error.errno != errno.EDQUOT:
            raise
        return
    raise ValueError("Scratch quota did not stop the next block")


def mount_scratch(work, mounts, requested):
    # Each rehearsal owns a fresh filesystem. Keep the journal and inode
    # tables outside the builder's quota, including on the smallest plan.
    require(work.parent == ROOT and work.resolve(strict=True) == work)
    require(requested in (2_000_000_000, 10_000_000_000, 20_000_000_000))
    disk = work / "disk"
    data = work / "data"
    data.mkdir()
    with disk.open("xb") as image:
        os.posix_fallocate(image.fileno(), 0, requested + 512 * 1024 * 1024)
    run("mkfs.ext4", "-q", "-F", "-m", "0", "-b", "4096", "-i", "32768",
        "-O", "quota,project", "-E", "nodiscard,quotatype=prjquota", disk)
    run("mount", "-t", "ext4", "-o", "loop,nosuid,nodev,prjquota", disk, data)
    mounts.append(data)
    os.chown(data, 1000, 1000)
    data.chmod(0o700)

    # The project ID is local to this disposable filesystem. Account for
    # extent metadata measured on the actual device as well as file data.
    project = "1002"
    run("chattr", "-p", project, "+P", data)
    block = os.statvfs(data).f_frsize
    require(block == 4096)
    rounded = (requested + block - 1) // block * block
    with tempfile.TemporaryFile(dir=data) as probe:
        os.posix_fallocate(probe.fileno(), 0, requested)
        os.fsync(probe.fileno())
        allocated = os.fstat(probe.fileno()).st_blocks * 512
    require(rounded <= allocated <= rounded + 1024 * 1024)
    baseline = data.stat().st_blocks * 512
    hard_kib = (baseline + allocated) // 1024
    run("setquota", "-P", project, "0", str(hard_kib), "0", "0", data)
    # Root can exceed a quota. Verify the byte allowance as the guest UID
    # through a single inherited descriptor before handing over the mount.
    with tempfile.TemporaryFile(dir=data) as probe:
        fd = probe.fileno()
        code = ("import os, errno, sys\n" + inspect.getsource(check_scratch_limit)
                + "\ncheck_scratch_limit(*map(int, sys.argv[1:]))\n")
        subprocess.run(["/usr/bin/python3", "-I", "-B", "-",
                        str(fd), str(requested), str(rounded), str(block)],
                       input=code, text=True, check=True, pass_fds=[fd], user=1000, group=1000,
                       extra_groups=[], timeout=30)
    return hard_kib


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
        mount_scratch(work, mounts, 2_000_000_000)
        result = handoff(work, scope, solve)
        require(result["executionId"] == scope["executionId"] and result["checked"] is True)
        print("Private Kata build, sealed transfer and offline scan verified.")
        if "image" in result:
            require(re.fullmatch(r"sha256:[0-9a-f]{64}", result["image"]))
            print("Guest rehearsal image", result["image"])
            return result["image"]
    finally:
        for path in reversed(mounts):
            run("umount", path)
        # Never walk a residual guest mount or clean unrelated directories.
        if work.parent == ROOT and not any(path.is_mount() for path in mounts):
            shutil.rmtree(work)


if __name__ == "__main__":
    rehearse()
