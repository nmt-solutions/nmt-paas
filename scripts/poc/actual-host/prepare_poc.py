import json
import pathlib
import subprocess
import urllib.request
from datetime import UTC, datetime

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
ROOT.mkdir(parents=True, exist_ok=True, mode=0o755)
(ROOT / "evidence").mkdir(exist_ok=True)
(ROOT / "downloads").mkdir(exist_ok=True)
(ROOT / "bin").mkdir(exist_ok=True)

marker = ROOT / "OWNED_BY_NMT_POC"
marker.write_text("NMT disposable POC fixtures; run 20261116-actual-host\n")


def run(command):
    result = subprocess.run(
        command, capture_output=True, text=True, timeout=20, check=False
    )
    return {"exit": result.returncode, "output": result.stdout.strip()}


report = {
    "checkedAt": datetime.now(UTC).isoformat(),
    "root": str(ROOT),
    "services": run(
        [
            "/usr/bin/systemctl",
            "list-units",
            "--type=service",
            "--state=running",
            "--no-pager",
            "--no-legend",
        ]
    ),
    "listeningPorts": run(["ss", "-H", "-lnt"]),
    "firmware": run(
        [
            "sh",
            "-c",
            "cat /sys/class/dmi/id/bios_vendor /sys/class/dmi/id/bios_version /sys/class/dmi/id/bios_date",
        ]
    ),
    "existingRuntimePaths": {
        str(path): path.exists()
        for path in [
            pathlib.Path("/opt/kata"),
            pathlib.Path("/run/containerd/containerd.sock"),
        ]
    },
    "releases": {},
}

for repository, version in [
    ("kata-containers/kata-containers", "4.3.1"),
    ("containerd/containerd", "v2.4.2"),
    ("moby/buildkit", "v0.34.2"),
]:
    url = "https://api.github.com/repos/" + repository + "/releases/tags/" + version
    request = urllib.request.Request(url, headers={"User-Agent": "nmt-host-poc"})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            release = json.load(response)
        assets = [
            {
                "name": asset["name"],
                "size": asset["size"],
                "url": asset["browser_download_url"],
                "digest": asset.get("digest"),
            }
            for asset in release["assets"]
            if (
                "amd64" in asset["name"]
                or "sha256" in asset["name"]
                or "SHA256" in asset["name"]
            )
            and not any(
                token in asset["name"]
                for token in ["debug", "go-static", "s390", "ppc64"]
            )
        ]
        report["releases"][repository] = {"tag": release["tag_name"], "assets": assets}
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        report["releases"][repository] = {"errorType": type(error).__name__}

report["nodeChecksums"] = {}
try:
    with urllib.request.urlopen(
        "https://nodejs.org/dist/v26.13.0/SHASUMS256.txt", timeout=20
    ) as response:
        checksums = response.read().decode()
    report["nodeChecksums"] = {
        "matchingLines": [
            line for line in checksums.splitlines() if "linux-x64.tar.xz" in line
        ]
    }
except (OSError, ValueError, subprocess.SubprocessError) as error:
    report["nodeChecksums"] = {"errorType": type(error).__name__}

(ROOT / "evidence" / "preparation.json").write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report))
