"""P05 free build scratch on a fresh, dedicated ext4 image."""

import errno
import os
import subprocess
import sys
from pathlib import Path


def scratch_hard_limit_kib(requested, block_bytes, baseline_kib):
    if requested <= 0 or block_bytes <= 0 or block_bytes % 1024 or baseline_kib < 0:
        raise ValueError("Invalid filesystem or quota measurement")

    # setquota takes KiB. The final partially used block is physical overhead.
    blocks = (requested + block_bytes - 1) // block_bytes
    return baseline_kib + blocks * (block_bytes // 1024)


def execute(*args):
    result = subprocess.run(
        args, check=True, capture_output=True, text=True, timeout=45
    )
    return result.stdout


def usage(mount, project):
    rows = execute("repquota", "-P", "-n", mount)
    for row in rows.splitlines():
        columns = row.split()
        if columns and columns[0] == "#" + project:
            return int(columns[2]), int(columns[4])
    raise RuntimeError("No project quota record for scratch")


def prepare_scratch(root, requested):
    mount = root / "build-scratch"
    image = root / "build-scratch.ext4"
    if mount.is_symlink() or mount.is_mount() or image.exists():
        raise RuntimeError("A fresh scratch fixture is required")
    mount.mkdir(exist_ok=True)
    if any(mount.iterdir()):
        raise RuntimeError("Refusing to cover existing scratch data")

    # Keep the journal and filesystem metadata outside the writable project.
    with image.open("xb") as output:
        output.truncate(requested + 300_000_000)
    execute(
        "mkfs.ext4",
        "-q",
        "-m",
        "0",
        "-O",
        "quota,project",
        "-E",
        "quotatype=prjquota",
        image,
    )
    execute("mount", "-o", "loop,prjquota", image, mount)
    try:
        return configure_project(mount, requested)
    except BaseException:
        execute("umount", mount)
        raise


def check_allocation(fd, requested, aligned, block):
    os.posix_fallocate(fd, 0, requested)
    try:
        os.posix_fallocate(fd, aligned, block)
    except OSError as error:
        if error.errno != errno.EDQUOT:
            raise
    else:
        raise RuntimeError("Scratch exceeded the configured quota")


def configure_project(mount: Path, requested):
    scratch = mount / "data"
    scratch.mkdir(mode=0o700)
    project = "1002"
    execute("chattr", "-p", project, "+P", scratch)
    os.chown(scratch, 1000, 1000)
    block = os.statvfs(scratch).f_frsize
    baseline, _ = usage(mount, project)
    limit = scratch_hard_limit_kib(requested, block, baseline)
    execute("setquota", "-P", project, "0", str(limit), "0", "0", mount)
    if usage(mount, project) != (baseline, limit):
        raise RuntimeError("Scratch quota readback mismatch")

    # Allocate as the builder, before staging any customer files. A full disk
    # (ENOSPC) cannot stand in for a functioning project quota (EDQUOT).
    probe = scratch / ".allocation-check"
    with probe.open("xb") as stream:
        probe.unlink()
        fd = stream.fileno()
        os.fchown(fd, 1000, 1000)
        aligned = (limit - baseline) * 1024
        subprocess.run(
            [
                sys.executable,
                "-I",
                __file__,
                str(fd),
                str(requested),
                str(aligned),
                str(block),
            ],
            pass_fds=(fd,),
            user=1000,
            group=1000,
            extra_groups=[],
            timeout=45,
            check=True,
        )
        if usage(mount, project) != (limit, limit):
            raise RuntimeError("Scratch allocation did not reach the configured quota")

    return scratch, {
        "requestedBytes": requested,
        "blockBytes": block,
        "baselineKiB": baseline,
        "hardLimitKiB": limit,
        "nextBlockRejected": True,
    }


if __name__ == "__main__":
    check_allocation(*map(int, sys.argv[1:]))
