"""Assemble review inputs on Linux without installing or starting any services."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import tomllib
import urllib.request

ASSETS = {
    "containerd-2.4.2-linux-amd64.tar.gz": (
        "https://github.com/containerd/containerd/releases/download/v2.4.2/",
        "35880c1dd4627e8ce56526bfabb39c144e83458ffdb197ce6f05d17d94d7d91e",
        {"bin/containerd": "containerd", "bin/ctr": "ctr"},
    ),
    "buildkit-v0.34.2.linux-amd64.tar.gz": (
        "https://github.com/moby/buildkit/releases/download/v0.34.2/",
        "b9f18b8e37eb450e9e5df03117045237cdd12d3c4a0034ffeeaa857852a15e13",
        {"bin/buildkitd": "buildkitd"},
    ),
    "node-v26.13.0-linux-x64.tar.xz": (
        "https://nodejs.org/dist/v26.13.0/",
        "d28a96af6c38596f6d9d97c0ee531c13d238d757742387d1928de822d959e997",
        {"node-v26.13.0-linux-x64/bin/node": "node"},
    ),
    "kata-static-4.3.1-amd64.tar.zst": (
        "https://github.com/kata-containers/kata-containers/releases/download/4.3.1/",
        "1463a2b86845f4d3d8e87f2f764ec59856fc0fee3520967a79ade32762be2e97",
        {
            "opt/kata/bin/qemu-system-x86_64": "qemu-system-x86_64",
            "opt/kata/share/kata-containers/vmlinux-6.18.56-208": "vmlinux.container",
            "opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml":
                "configuration.toml",
        },
    ),
}
# The upstream runtime-rs shim drops the OCI PID limit. Both the shim and
# the guest agent must preserve it. Never fall back to the stock pair.
PID_RUNTIME = {
    "containerd-shim-kata-v2": "d03bf1e989555b13b1ee62bfc37b7acb02f1946258ed0605e48f73ada361168e",
    "kata-containers.img": "52dbe96b7f9c52322156dc11135d20415428b83e20cf7f64cc813b7e975a1a31",
}
PG_INDEX = "sha256:f1ea2a1a4fb7b68d4836be1fdcb8a6466a89b072158bf9d97663600538c294c5"
VERSION = ("containerd 2.4.2 / Kata 4.3.1 runtime-rs / bundled-qemu 11.0.1 / "
           "BuildKit 0.34.2 / Node 26.13.0 / PostgreSQL 18.6")


def sha(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def download(cache, name, url, pin, headers=None):
    path = cache / name
    if not path.exists():
        with tempfile.NamedTemporaryFile(dir=cache, delete=False) as stream:
            partial = Path(stream.name)
        try:
            if headers:
                request = urllib.request.Request(url)
                # Never forward registry credentials to the blob CDN.
                for key, value in headers.items():
                    request.add_unredirected_header(key, value)
                with urllib.request.urlopen(request, timeout=90) as response, partial.open("wb") as out:
                    shutil.copyfileobj(response, out)
            else:
                subprocess.run(["curl", "--proto", "=https", "--proto-redir", "=https",
                                "-fsSL", "--retry", "3", "--max-time", "1200", "-o",
                                str(partial), url], check=True)
            if sha(partial) != pin:
                raise ValueError("Unexpected upstream digest for " + name)
            partial.replace(path)
        finally:
            partial.unlink(missing_ok=True)
    if path.is_symlink() or sha(path) != pin:
        raise ValueError("Unverified cache entry " + name)
    return path


def copy_members(archive, entries, target):
    missing = entries.copy()
    with tarfile.open(archive, mode="r|*") as files:
        for member in files:
            name = member.name.removeprefix("./")
            if name not in missing:
                continue
            if not member.isfile() or not member.size:
                raise ValueError("Invalid archive member " + name)
            path = target / missing.pop(name)
            with files.extractfile(member) as source, path.open("xb") as dest:
                shutil.copyfileobj(source, dest)
            path.chmod(0o600 if path.suffix == ".toml" else 0o700)
            if not missing:
                return
    raise ValueError("Missing payload " + ", ".join(missing))


def postgres(cache, target):
    endpoint = "https://registry-1.docker.io/v2/library/postgres/"
    token = "https://auth.docker.io/token?service=registry.docker.io&scope=repository:library/postgres:pull"
    with urllib.request.urlopen(token, timeout=30) as response:
        headers = {"Authorization": "Bearer " + json.load(response)["token"]}
    headers["Accept"] = ("application/vnd.oci.image.index.v1+json,"
                         "application/vnd.oci.image.manifest.v1+json")

    def fetch(kind, digest):
        pin = digest.removeprefix("sha256:")
        if len(pin) != 64 or any(c not in "0123456789abcdef" for c in pin):
            raise ValueError("Unexpected OCI digest")
        return download(cache, pin, endpoint + kind + "/" + digest, pin, headers)

    index = json.loads(fetch("manifests", PG_INDEX).read_bytes())
    image, = [item for item in index["manifests"]
              if item["platform"].get("os") == "linux"
              and item["platform"].get("architecture") == "amd64"]
    manifest = json.loads(fetch("manifests", image["digest"]).read_bytes())
    # Read from newest to oldest, selecting only the regular binary. Do not
    # extract image paths, entrypoints, symlinks or a root filesystem.
    binary = "usr/lib/postgresql/18/bin/postgres"
    for layer in reversed(manifest["layers"]):
        archive = fetch("blobs", layer["digest"])
        with tarfile.open(archive, mode="r|*") as files:
            for member in files:
                name = member.name.removeprefix("./")
                if name == "usr/lib/postgresql/18/bin/.wh.postgres":
                    raise ValueError("Removed PostgreSQL binary")
                if name == binary:
                    copy_members(archive, {binary: "postgres"}, target)
                    return
    raise ValueError("PostgreSQL payload missing")


def copy_pid_runtime(source, candidate):
    if source.is_symlink() or not source.is_dir():
        raise ValueError("Supply the reviewed Kata pair in pid-runtime")
    for name, pin in PID_RUNTIME.items():
        path = source / name
        if path.is_symlink() or not path.is_file():
            raise ValueError("Missing or linked Kata artifact " + name)
        dest = candidate / name
        shutil.copyfile(path, dest)
        if sha(dest) != pin:
            raise ValueError("Unverified Kata artifact " + name)
        dest.chmod(0o700 if name == "containerd-shim-kata-v2" else 0o600)


def configure(candidate):
    # Reproduce the tested POC's guest overhead and lock annotation overrides.
    # Leave the installed copy under /opt/kata unchanged.
    kata = candidate / "configuration.toml"
    config = kata.read_text()
    # The default virtiofsd raises its file limit to one million descriptors.
    # Zero preserves the hard and soft limits inherited from the service.
    settings = {
        "enable_annotations": "[]",
        "overhead_memory": "256",
        "overhead_vcpus": "0.25",
        "virtio_fs_extra_args": '["--rlimit-nofile=0", "--thread-pool-size=1", "-o", "announce_submounts"]',
        "image": '"/opt/nmt/bundle/kata-containers.img"',
    }
    for key, value in settings.items():
        config, count = re.subn("^" + key + r"\s*=.*$", key + " = " + value,
                                config, flags=re.MULTILINE)
        if count != 1:
            raise ValueError("Unexpected Kata setting " + key)
    tomllib.loads(config)
    kata.write_text(config)
    # Each execution supplies its own root, state and Unix socket at launch.
    isolated = (
        "version = 3\n"
        "imports = []\n"
        'disabled_plugins = ["io.containerd.cri.v1.images", "io.containerd.cri.v1.runtime"]\n'
    )
    (candidate / "execution-containerd.toml").write_text(isolated)
    (candidate / "containerd.toml").write_text(
        isolated + 'root = "/var/lib/nmt/capacity/containerd"\n'
        'state = "/run/nmt/containerd"\n'
        '[grpc]\naddress = "/run/containerd/containerd.sock"\n'
    )
    for name in ("execution-containerd.toml", "containerd.toml"):
        subprocess.run([str(candidate / "containerd"), "--config", str(candidate / name),
                        "config", "dump"], check=True, stdout=subprocess.DEVNULL)


def prepare(directory):
    os.umask(0o077)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    cache = directory / "downloads"
    cache.mkdir(mode=0o700, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=directory) as scratch:
        candidate = Path(scratch)
        copy_pid_runtime(directory / "pid-runtime", candidate)
        for name, (base, pin, files) in ASSETS.items():
            path = download(cache, name, base + name, pin)
            copy_members(path, files, candidate)
            print("Verified", name, flush=True)
        postgres(cache, candidate)
        print("Verified PostgreSQL 18.6 linux/amd64", flush=True)
        configure(candidate)
        canary = Path(__file__).with_name("canary.py")
        shutil.copyfile(canary, candidate / "nmt-canary")
        (candidate / "nmt-canary").chmod(0o700)
        unit = Path(__file__).with_name("nmt-workload-tunnel.service")
        shutil.copyfile(unit, candidate / unit.name)
        (candidate / "runtime-versions").write_text(VERSION + "\n")
        pins = {path.name: sha(path) for path in sorted(candidate.iterdir())}
        # Deliberately distinct from the independently approved manifest.
        receipt = json.dumps(pins, indent=2) + "\n"
        output = directory / hashlib.sha256(receipt.encode()).hexdigest()[:16]
        if output.exists():
            if any(sha(output / name) != digest for name, digest in pins.items()):
                raise ValueError("Existing payload has changed")
        else:
            (candidate / "inventory.json").write_text(receipt)
            candidate.rename(output)
        print("Review inputs", output)


if __name__ == "__main__":
    prepare(Path(sys.argv[1]))
