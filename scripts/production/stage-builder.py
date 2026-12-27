"""Stage the offline Kata builder from verified local artifacts on maryam."""

import hashlib
import gzip
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile


BUILDER = "b2eef63fa76615a59fdab47309743d3018219574b8fcece77d38296704154f44"
JOB_NODE = "51d24d08800f352afae68628d883e63db3f2c4dd807b7ddb6f805dc6b9ef8c0e"
APP_NODE = "6bfca7f9381ff28b8e2293246673223da0b47e49e187ffbc9b82418536b6a7b0"
PINS = {
    JOB_NODE: "sha256:cc5f04ced8143ed8d192cc681d1bcc9fb0ffb6f456c2172bcda6f7c4112b0f64",
    APP_NODE: "sha256:e6f781f824f86c85afad5476484ebd937cdf75be32b2528aaf868982e9c16269",
}
CONTAINERD = "35880c1dd4627e8ce56526bfabb39c144e83458ffdb197ce6f05d17d94d7d91e"
ROOT = Path("/opt/nmt/build")


def store(directory, data, kind):
    digest = hashlib.sha256(data).hexdigest()
    (directory / digest).write_bytes(data)
    return {"digest": "sha256:" + digest, "size": len(data),
            "mediaType": "application/vnd.oci.image." + kind}


def stage_base(blobs, layout, source):
    # Rewrite only these verified upstream layers. Keep all package metadata
    # for scanning. The broker still checks every exported byte and path.
    if source not in PINS:
        raise ValueError("Unapproved input")
    manifest = json.loads(checked(blobs / source, source).read_bytes())
    config_pin = manifest["config"]["digest"][7:]
    config = json.loads(checked(blobs / config_pin, config_pin).read_bytes())
    directory = layout / "blobs/sha256"
    directory.mkdir(parents=True)
    for i, layer in enumerate(manifest["layers"]):
        pin = layer["digest"][7:]
        with tempfile.TemporaryFile(dir=layout) as stream:
            with tarfile.open(checked(blobs / pin, pin)) as src, tarfile.open(
                fileobj=stream, mode="w", format=tarfile.PAX_FORMAT
            ) as dest:
                for entry in src:
                    if entry.isdir() and entry.name == ".":
                        continue
                    # The runtime creates /dev. Never put device nodes in a
                    # transported layer, even for the fixed rehearsal image.
                    if entry.ischr() and entry.name in (
                        "dev/console", "dev/null", "dev/random", "dev/urandom", "dev/zero"
                    ):
                        continue
                    if entry.issym() and entry.linkname.startswith("/"):
                        parent = os.path.dirname("/" + entry.name)
                        entry = entry.replace(linkname=os.path.relpath(entry.linkname, parent))
                    if entry.islnk():
                        entry = src.getmember(entry.linkname).replace(name=entry.name)
                        # Read the hardlink's original bytes by their stored offset.
                    data = src.extractfile(entry) if entry.isfile() else None
                    dest.addfile(entry, data)
            stream.seek(0)
            raw = stream.read()
        config["rootfs"]["diff_ids"][i] = "sha256:" + hashlib.sha256(raw).hexdigest()
        packed = gzip.compress(raw, compresslevel=6, mtime=0)
        manifest["layers"][i] = store(directory, packed, "layer.v1.tar+gzip")
    manifest["config"] = store(directory, json.dumps(config).encode(), "config.v1+json")
    reference = store(directory, json.dumps(manifest).encode(), "manifest.v1+json")
    if reference["digest"] != PINS[source]:
        raise ValueError("Offline base differs from the broker pin")
    (layout / "oci-layout").write_text('{"imageLayoutVersion":"1.0.0"}')
    (layout / "index.json").write_text(json.dumps({"schemaVersion": 2, "manifests": [reference]}))
    print("Offline Node image", reference["digest"])


def checked(file, digest):
    if not file.is_file() or file.is_symlink():
        raise ValueError("Missing artifact")
    with file.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
            raise ValueError("Unexpected artifact digest")
    return file


def verify_base(layout, source):
    directory = layout / "blobs/sha256"
    pin = PINS[source].removeprefix("sha256:")
    raw = checked(directory / pin, pin).read_bytes()
    manifest = json.loads(raw)
    files = {pin}
    for item in [manifest["config"], *manifest["layers"]]:
        digest = item["digest"].removeprefix("sha256:")
        if checked(directory / digest, digest).stat().st_size != item["size"]:
            raise ValueError("Incorrect image blob size")
        files.add(digest)
    reference = {"digest": PINS[source], "size": len(raw),
                 "mediaType": "application/vnd.oci.image.manifest.v1+json"}
    return reference, files


def add_app_base(layout, blobs):
    # The broker selects an exact digest. Keep the SDK image available to
    # the job path without allowing a repository to choose either image.
    job, _ = verify_base(layout, JOB_NODE)
    index = layout / "index.json"
    if index.is_symlink() or json.loads(index.read_bytes()) != {"schemaVersion": 2, "manifests": [job]}:
        raise ValueError("Expected the original job-only image store")
    with tempfile.TemporaryDirectory(dir=layout.parent) as scratch:
        candidate = Path(scratch) / "apps"
        stage_base(blobs, candidate, APP_NODE)
        app, files = verify_base(candidate, APP_NODE)
        for digest in sorted(files):
            destination = layout / "blobs/sha256" / digest
            if destination.exists():
                checked(destination, digest)
            else:
                os.link(candidate / "blobs/sha256" / digest, destination)
        verify_base(layout, APP_NODE)
        pending = Path(scratch) / "index.json"
        pending.write_text(json.dumps({"schemaVersion": 2, "manifests": [job, app]}))
        pending.replace(index)


def install(cache, target, app_blobs):
    blobs = cache / "containerd-root/io.containerd.content.v1.content/blobs/sha256"
    archive = cache / "downloads/containerd-2.4.2-linux-amd64.tar.gz"
    with tarfile.open(checked(archive, CONTAINERD)) as bundle:
        for exe in ("containerd", "ctr"):
            bundle.extract("bin/" + exe, path=target, filter="data")

    def image(digest):
        manifest = checked(blobs / digest, digest)
        info = json.loads(manifest.read_bytes())
        files = [manifest]
        for entry in [info["config"], *info["layers"]]:
            pin = entry["digest"].removeprefix("sha256:")
            files.append(checked(blobs / pin, pin))
        return files

    # Only this fixed upstream builder image is unpacked on the host.
    # Neither user-supplied layers nor their filenames enter the installer.
    root = target / "guest"
    root.mkdir()
    def builder_member(member, destination):
        # Resolve absolute image links against the guest root, including
        # BusyBox aliases that a later layer may replace.
        if member.issym() and member.linkname.startswith("/"):
            parent = os.path.dirname("/" + member.name)
            member = member.replace(linkname=os.path.relpath(member.linkname, parent))
        return tarfile.tar_filter(member, destination)

    for layer in image(BUILDER)[2:]:
        with tarfile.open(layer) as archive:
            archive.extractall(root, filter=builder_member)
    for helper, capability in (("newuidmap", "setuid"), ("newgidmap", "setgid")):
        exe = root / "usr/bin" / helper
        exe.chmod(0o755)
        subprocess.run(["setcap", "cap_" + capability + "=ep", exe], check=True)
    for path in ("context", "scratch", "run/nmt-build", "nmt/base"):
        (root / path).mkdir(parents=True, exist_ok=True)

    stage_base(blobs, root / "nmt/base", JOB_NODE)
    add_app_base(root / "nmt/base", app_blobs)
    (target / "containerd.toml").write_text(
        'version = 3\nimports = []\n'
        'disabled_plugins = ["io.containerd.cri.v1.images", "io.containerd.cri.v1.runtime"]\n'
    )


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--add-app-base" and os.geteuid() == 0:
        if any(Path(path).exists() for path in ("/etc/nmt/runtime.digest", "/etc/nmt/executions.json",
                                                "/run/nmt/provisioner.sock")):
            raise SystemExit("Only an inactive, unapproved builder may be updated")
        os.umask(0o022)
        layout = ROOT / "offline/guest/nmt/base"
        if layout.resolve(strict=True) != layout or (layout / "blobs/sha256").resolve(strict=True) != layout / "blobs/sha256":
            raise SystemExit("Unexpected image store")
        add_app_base(layout, Path(sys.argv[2]))
        raise SystemExit(0)
    if os.geteuid() or len(sys.argv) not in (2, 3) or (ROOT / "offline").exists():
        raise SystemExit("Expected root, local artifact caches and a fresh destination")
    # The parent is root-only. Inside the guest UID 1000 must reach its
    # entrypoint and read the pinned base, even under an installer umask of 077.
    os.umask(0o022)
    with tempfile.TemporaryDirectory(dir=ROOT) as path:
        candidate = Path(path) / "offline"
        candidate.mkdir()
        cache = Path(sys.argv[1])
        app_blobs = Path(sys.argv[2]) if len(sys.argv) == 3 else cache / "app-blobs"
        install(cache, candidate, app_blobs)
        candidate.rename(ROOT / "offline")
