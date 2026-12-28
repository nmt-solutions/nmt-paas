"""Stage the offline Kata builder from verified local artifacts on maryam."""

import hashlib
import gzip
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile


BUILDER = "b2eef63fa76615a59fdab47309743d3018219574b8fcece77d38296704154f44"
APP_NODE = "6bfca7f9381ff28b8e2293246673223da0b47e49e187ffbc9b82418536b6a7b0"
# https://packages.wolfi.dev/os/x86_64/libatomic-16.2.0-r5.apk
LIBATOMIC = "931b4e9f5ad7f6ebe5b40e1ea3f3045510e47a86c8c1470c04f72cf41eee2e46"
APP_PIN = "sha256:e6f781f824f86c85afad5476484ebd937cdf75be32b2528aaf868982e9c16269"
JOB_PIN = "sha256:7e364356df6cc2b8ffe79072a584608317a1330f538b533bf130490f281eaccd"
RUNTIME_PIN = "sha256:9eeed536fdbf57033c5427092204c1a5acdae8e44ee7d1623e82b6e3e9d03b5b"
CONTAINERD = "35880c1dd4627e8ce56526bfabb39c144e83458ffdb197ce6f05d17d94d7d91e"
ROOT = Path("/opt/nmt/build")


def store(directory, data, kind):
    digest = hashlib.sha256(data).hexdigest()
    (directory / digest).write_bytes(data)
    return {"digest": "sha256:" + digest, "size": len(data),
            "mediaType": "application/vnd.oci.image." + kind}


def stage_bases(blobs, layout):
    # Rewrite only these verified upstream layers. Keep all package metadata
    # for scanning. The broker still checks every exported byte and path.
    manifest = json.loads(checked(blobs / APP_NODE, APP_NODE).read_bytes())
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
    if reference["digest"] != APP_PIN:
        raise ValueError("Application image differs from the broker pin")
    job = derive_job_image(layout)
    if job["digest"] != JOB_PIN:
        raise ValueError("Job image differs from the broker pin")
    atomic = checked(blobs / LIBATOMIC, LIBATOMIC)
    runtime = derive_runtime_image(directory, manifest, config, atomic)
    if runtime["digest"] != RUNTIME_PIN:
        raise ValueError("Unexpected runtime base " + runtime["digest"])
    (layout / "oci-layout").write_text('{"imageLayoutVersion":"1.0.0"}')
    index = {"schemaVersion": 2, "manifests": [reference, job, runtime]}
    (layout / "index.json").write_text(json.dumps(index))
    print("Verified default and selectable Node images", APP_PIN, JOB_PIN, RUNTIME_PIN)


def derive_runtime_image(directory, manifest, config, atomic):
    # This pinned manifest has Node and its ICU data in the first two
    # layers. Omit those layers but retain the scanned npm and node-gyp.
    # The final apko package list must describe the layers actually shipped.
    layers = manifest["layers"][2:]
    config["rootfs"]["diff_ids"] = config["rootfs"]["diff_ids"][2:]
    config["history"] = config["history"][2:]
    config["config"]["User"] = "1000:1000"
    config["config"]["Entrypoint"] = ["/usr/local/bin/node"]
    last = layers[-1]["digest"][7:]
    stream = io.BytesIO()
    with tarfile.open(checked(directory / last, last)) as source, tarfile.open(
        fileobj=stream, mode="w", format=tarfile.PAX_FORMAT
    ) as output:
        for entry in source:
            content = source.extractfile(entry) if entry.isfile() else None
            if entry.name in ("usr/lib/apk/db/installed", "etc/apk/world"):
                data = os_inventory(entry.name, content.read())
                if entry.name == "etc/apk/world":
                    data += b"libatomic=16.2.0-r5\n"
                else:
                    data += (b"P:libatomic\nV:16.2.0-r5\nA:x86_64\no:gcc\n"
                             b"L:GPL-3.0-or-later WITH GCC-exception-3.1\n\n")
                entry = entry.replace()
                entry.size = len(data)
                content = io.BytesIO(data)
            output.addfile(entry, content)
        report = tarfile.TarInfo("nmt")
        report.type = tarfile.DIRTYPE
        report.uid = report.gid = 1000
        report.mode = 0o755
        output.addfile(report)
        # Official Node 26 binaries dynamically link libatomic. Include the
        # matching Wolfi library and package SBOM, never APK control scripts.
        with tarfile.open(atomic) as package:
            for name in ("usr/lib/libatomic.so.1", "usr/lib/libatomic.so.1.2.0",
                         "usr/lib/libatomic_asneeded.so",
                         "var/lib/db/sbom/libatomic-16.2.0-r5.spdx.json"):
                member = package.getmember(name)
                source_file = package.extractfile(member) if member.isfile() else None
                # APK's private checksum record is not an OCI tar field.
                # The package and resulting image each have a SHA-256 pin.
                member.pax_headers.pop("APK-TOOLS.checksum.SHA1", None)
                output.addfile(member, source_file)
    raw = stream.getvalue()
    config["rootfs"]["diff_ids"][-1] = "sha256:" + hashlib.sha256(raw).hexdigest()
    packed = gzip.compress(raw, compresslevel=6, mtime=0)
    layers[-1] = store(directory, packed, "layer.v1.tar+gzip")
    manifest["layers"] = layers
    manifest["config"] = store(directory, json.dumps(config).encode(), "config.v1+json")
    return store(directory, json.dumps(manifest).encode(), "manifest.v1+json")


def os_inventory(name, data):
    omitted = {b"nodejs-26", b"icu79-data-full", b"libicu79"}
    installed = name == "usr/lib/apk/db/installed"
    separator = b"\n\n" if installed else b"\n"
    kept = []
    for record in data.split(separator):
        package = (record.partition(b"\n")[0].removeprefix(b"P:") if installed
                   else record.partition(b"=")[0])
        if package in omitted:
            omitted.remove(package)
        else:
            kept.append(record)
    if omitted:
        raise ValueError("Unexpected package inventory")
    return separator.join(kept)


def checked(file, digest):
    if not file.is_file() or file.is_symlink():
        raise ValueError("Missing artifact")
    with file.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
            raise ValueError("Unexpected artifact digest")
    return file


def job_layer():
    # Supply the existing SDK executable path and a writable discovery
    # directory without a privileged RUN or any customer-controlled paths.
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for path, owner in (("usr/local/bin", 0), ("nmt", 1000)):
            entry = tarfile.TarInfo(path)
            entry.type = tarfile.DIRTYPE
            entry.mode = 0o755
            entry.uid = entry.gid = owner
            archive.addfile(entry)
        link = tarfile.TarInfo("usr/local/bin/node")
        link.type = tarfile.SYMTYPE
        link.mode = 0o777
        link.linkname = "../../bin/node"
        archive.addfile(link)
    return stream.getvalue()


def derive_job_image(layout):
    directory = layout / "blobs/sha256"
    pin = APP_PIN.removeprefix("sha256:")
    manifest = json.loads(checked(directory / pin, pin).read_bytes())
    config_pin = manifest["config"]["digest"].removeprefix("sha256:")
    config = json.loads(checked(directory / config_pin, config_pin).read_bytes())
    layer = job_layer()
    config["rootfs"]["diff_ids"].append("sha256:" + hashlib.sha256(layer).hexdigest())
    config["config"]["User"] = "1000:1000"
    if config.get("history"):
        config["history"].append({"created_by": "NMT Jobs SDK layout"})
    packed = gzip.compress(layer, compresslevel=6, mtime=0)
    manifest["layers"].append(store(directory, packed, "layer.v1.tar+gzip"))
    manifest["config"] = store(directory, json.dumps(config).encode(), "config.v1+json")
    return store(directory, json.dumps(manifest).encode(), "manifest.v1+json")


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

    stage_bases(app_blobs, root / "nmt/base")
    (target / "containerd.toml").write_text(
        'version = 3\nimports = []\n'
        'disabled_plugins = ["io.containerd.cri.v1.images", "io.containerd.cri.v1.runtime"]\n'
    )


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--stage-images" and os.geteuid() == 0:
        # Stage into a new directory for review. Never edit installed images.
        os.umask(0o022)
        target = Path(sys.argv[3])
        if target.exists() or target.is_symlink():
            raise SystemExit("Expected a fresh candidate path")
        with tempfile.TemporaryDirectory(dir=target.parent) as path:
            candidate = Path(path) / "base"
            stage_bases(Path(sys.argv[2]), candidate)
            candidate.rename(target)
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
