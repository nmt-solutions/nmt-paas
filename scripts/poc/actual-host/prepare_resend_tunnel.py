"""Pin the official temporary-tunnel client without installing a service."""

import argparse
import hashlib
import json
import pathlib
import subprocess

import requests

parser = argparse.ArgumentParser()
parser.add_argument("--private-directory", type=pathlib.Path, required=True)
arguments = parser.parse_args()
private = arguments.private_directory
assert (private / "provider-secret-refs.json").is_file()
destination = private / "tools"
destination.mkdir(exist_ok=True)
response = requests.get(
    "https://api.github.com/repos/cloudflare/cloudflared/releases/latest",
    timeout=(10, 30),
)
response.raise_for_status()
release = response.json()
asset = next(
    item
    for item in release["assets"]
    if item["name"] == "cloudflared-windows-amd64.exe"
)
assert asset["browser_download_url"].startswith(
    "https://github.com/cloudflare/cloudflared/releases/download/"
)
assert asset["digest"].startswith("sha256:")
expected = asset["digest"].split(":", 1)[1]
binary = destination / ("cloudflared-" + release["tag_name"] + "-windows-amd64.exe")
if not binary.exists():
    download = requests.get(asset["browser_download_url"], timeout=(10, 90))
    download.raise_for_status()
    assert hashlib.sha256(download.content).hexdigest() == expected
    binary.write_bytes(download.content)
assert hashlib.sha256(binary.read_bytes()).hexdigest() == expected
result = subprocess.run(
    [str(binary), "--version"],
    capture_output=True,
    text=True,
    check=True,
    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
)
(private / "resend-tunnel-client.json").write_text(
    json.dumps({"file": str(binary), "sha256": expected}, indent=2) + "\n",
    encoding="utf-8",
)
report = {
    "source": release["html_url"],
    "tag": release["tag_name"],
    "asset": asset["name"],
    "sha256": expected,
    "providerDigestMatched": True,
    "version": result.stdout.strip(),
    "installedService": False,
    "tunnelStarted": False,
    "purpose": "Temporary signature-verified Resend POC callback only; no account key, Workers API or production DNS changes",
}
evidence = (
    pathlib.Path(__file__).resolve().parents[3]
    / "docs/poc/evidence/2026-11-16-actual-host"
)
(evidence / "resend-tunnel-tool.json").write_text(
    json.dumps(report, indent=2) + "\n", encoding="utf-8"
)
print(json.dumps(report))
