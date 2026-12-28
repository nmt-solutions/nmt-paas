import hashlib
import json
import os
import pathlib
import subprocess
import urllib.request

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
report = {"packages": {}, "artifacts": {}, "versions": {}}


def record():
    (ROOT / "evidence" / "installation.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )


def run(arguments, timeout=600):
    result = subprocess.run(
        arguments, capture_output=True, text=True, timeout=timeout, check=False
    )
    if result.returncode:
        print(result.stdout[-2000:] + result.stderr[-2000:], flush=True)
        raise RuntimeError("Command failed: " + arguments[0])
    return result.stdout.strip()


environment = os.environ.copy()
environment["DEBIAN_FRONTEND"] = "noninteractive"
for arguments in [
    ["apt-get", "-q", "update"],
    [
        "apt-get",
        "-q",
        "-y",
        "--no-install-recommends",
        "install",
        "zstd",
        "curl",
        "uidmap",
        "fuse3",
        "nftables",
        "cryptsetup-bin",
        "quota",
        "libcap2-bin",
    ],
]:
    result = subprocess.run(
        arguments,
        capture_output=True,
        text=True,
        timeout=600,
        env=environment,
        check=False,
    )
    report["packages"][" ".join(arguments[:3])] = {
        "exit": result.returncode,
        "tail": (result.stdout + result.stderr)[-1500:],
    }
    record()
    if result.returncode:
        raise RuntimeError("Package prerequisite installation failed")

preparation = json.loads((ROOT / "evidence" / "preparation.json").read_text())
selected = [
    ("containerd/containerd", "containerd-2.4.2-linux-amd64.tar.gz"),
    ("moby/buildkit", "buildkit-v0.34.2.linux-amd64.tar.gz"),
    ("kata-containers/kata-containers", "kata-static-4.3.1-amd64.tar.zst"),
]

for repository, name in selected:
    asset = next(
        asset
        for asset in preparation["releases"][repository]["assets"]
        if asset["name"] == name
    )
    destination = ROOT / "downloads" / name
    if not destination.exists():
        print("Downloading " + name, flush=True)
        with (
            urllib.request.urlopen(asset["url"], timeout=60) as response,
            destination.open("wb") as output,
        ):
            while block := response.read(1024 * 1024):
                output.write(block)
    digest = hashlib.file_digest(destination.open("rb"), "sha256").hexdigest()
    assert "sha256:" + digest == asset["digest"], "Release digest mismatch"
    report["artifacts"][name] = {
        "sha256": digest,
        "size": destination.stat().st_size,
        "verified": True,
    }
    record()

    if repository == "kata-containers/kata-containers":
        assert not pathlib.Path("/opt/kata").exists(), (
            "Refusing to overwrite an existing Kata installation"
        )
        listing = run(["tar", "--zstd", "-tf", str(destination)])
        members = listing.splitlines()
        assert all(
            member.lstrip("./").startswith("opt/kata/")
            or member.lstrip("./") in ["opt", "opt/", "opt/kata", ""]
            for member in members
        )
        run(["tar", "--zstd", "-xf", str(destination), "-C", "/"], timeout=300)
        pathlib.Path("/opt/kata/OWNED_BY_NMT_POC_20261116").write_text(str(ROOT) + "\n")
        report["kataConfigurations"] = [
            str(path)
            for path in pathlib.Path("/opt/kata").rglob("configuration*qemu*.toml")
        ]
        report["kataRuntimeExecutables"] = [
            str(path)
            for path in pathlib.Path("/opt/kata").rglob("containerd-shim-kata-v2")
        ]
    else:
        run(["tar", "-xzf", str(destination), "-C", str(ROOT)])
    record()

node_name = "node-v26.13.0-linux-x64.tar.xz"
node_archive = ROOT / "downloads" / node_name
if not node_archive.exists():
    with (
        urllib.request.urlopen(
            "https://nodejs.org/dist/v26.13.0/" + node_name, timeout=60
        ) as response,
        node_archive.open("wb") as output,
    ):
        while block := response.read(1024 * 1024):
            output.write(block)
node_sha = hashlib.file_digest(node_archive.open("rb"), "sha256").hexdigest()
expected_sha = preparation["nodeChecksums"]["matchingLines"][0].split()[0]
assert node_sha == expected_sha
report["artifacts"][node_name] = {"sha256": node_sha, "verified": True}
run(["tar", "-xJf", str(node_archive), "-C", str(ROOT)])

for label, arguments in {
    "containerd": [str(ROOT / "bin/containerd"), "--version"],
    "buildkit": [str(ROOT / "bin/buildctl"), "--version"],
    "node": [str(ROOT / "node-v26.13.0-linux-x64/bin/node"), "--version"],
}.items():
    report["versions"][label] = run(arguments)

record()
print(json.dumps(report), flush=True)
