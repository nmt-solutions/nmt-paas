import hashlib
import json
import pathlib
import sys
import tarfile
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host")
from runtime_helpers import CONFIG, CTR, ROOT, command, remove_container

IDENTIFIER = "nmt-poc-local-registry-2"
BRIDGE = "nregbr0"
NAMESPACE = "npoc-registry"
BASE = "http://172.31.242.2:5000"
REPOSITORY = "/v2/poc/fixture"
report = {
    "provider": "isolated local distribution-registry fixture",
    "realGhcrPassed": False,
    "authenticationLimitation": "No authentication in this isolated transport fixture. It does not verify private GHCR permissions, TLS, credential revocation or provider authority separation.",
    "cases": {},
}


def save():
    (ROOT / "evidence/local-registry.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )


def run(name, arguments):
    result = command(arguments)
    report["cases"][name] = result
    save()
    if result["exit"]:
        raise RuntimeError(name + " failed")
    return result


def http(method, path, body=None, media_type=None):
    url = path if path.startswith(BASE) else BASE + path
    assert urllib.parse.urlsplit(url).hostname == "172.31.242.2"
    headers = {}
    if media_type:
        headers["Accept" if method in ["GET", "HEAD"] else "Content-Type"] = media_type
    request = urllib.request.Request(url, data=body, method=method, headers=headers)
    with urllib.request.urlopen(request, timeout=30) as response:
        return response.status, response.headers, response.read()


data = ROOT / "registry-fixture-data"
data.mkdir(exist_ok=True)
try:
    run("bridge", ["ip", "link", "add", BRIDGE, "type", "bridge"])
    run("bridgeAddress", ["ip", "addr", "add", "172.31.242.1/29", "dev", BRIDGE])
    run("bridgeUp", ["ip", "link", "set", BRIDGE, "up"])
    run("namespace", ["ip", "netns", "add", NAMESPACE])
    run(
        "veth",
        [
            "ip",
            "link",
            "add",
            "nreg-host",
            "type",
            "veth",
            "peer",
            "name",
            "nreg-guest",
        ],
    )
    run("bridgePort", ["ip", "link", "set", "nreg-host", "master", BRIDGE])
    run("hostPortUp", ["ip", "link", "set", "nreg-host", "up"])
    run("movePeer", ["ip", "link", "set", "nreg-guest", "netns", NAMESPACE])
    run(
        "peerAddress",
        ["ip", "-n", NAMESPACE, "addr", "add", "172.31.242.2/29", "dev", "nreg-guest"],
    )
    run("peerUp", ["ip", "-n", NAMESPACE, "link", "set", "nreg-guest", "up"])
    run("loopback", ["ip", "-n", NAMESPACE, "link", "set", "lo", "up"])
    rules = ROOT / "registry-isolation.nft"
    rules.write_text("""
table inet nmt_poc_registry_20261116 {
    chain forward {
        type filter hook forward priority -200; policy accept;
        iifname "nregbr0" drop
        oifname "nregbr0" drop
    }
}
""")
    run("isolateRegistryNetwork", ["nft", "-f", str(rules)])
    run(
        "startRegistry",
        CTR
        + [
            "run",
            "--detach",
            "--runtime",
            "io.containerd.kata.v2",
            "--runtime-config-path",
            CONFIG,
            "--with-ns",
            "network:/var/run/netns/" + NAMESPACE,
            "--mount",
            "type=bind,src=" + str(data) + ",dst=/var/lib/registry,options=rbind:rw",
            "--env",
            "REGISTRY_HTTP_ADDR=0.0.0.0:5000",
            "--memory-limit",
            "256000000",
            "--cpu-quota",
            "50000",
            "--cpu-period",
            "100000",
            "docker.io/library/registry:3",
            IDENTIFIER,
            "/bin/registry",
            "serve",
            "/etc/distribution/config.yml",
        ],
    )
    for attempt in range(30):
        try:
            status, _, _ = http("GET", "/v2/")
            if status == 200:
                break
        except (OSError, urllib.error.URLError):
            time.sleep(0.25)
    assert status == 200
    archive_path = ROOT / "build-scratch/data/built.oci.tar"
    with tarfile.open(archive_path) as archive:
        index_bytes = archive.extractfile("index.json").read()
        index = json.loads(index_bytes)
        descriptor = index["manifests"][0]
        for member in archive.getmembers():
            if not member.isfile() or not member.name.startswith("blobs/sha256/"):
                continue
            body = archive.extractfile(member).read()
            digest = "sha256:" + hashlib.sha256(body).hexdigest()
            assert digest.split(":")[1] == pathlib.PurePosixPath(member.name).name
            status, headers, _ = http("POST", REPOSITORY + "/blobs/uploads/", b"")
            assert status == 202
            location = headers["Location"]
            if location.startswith("/"):
                location = BASE + location
            location += ("&" if "?" in location else "?") + urllib.parse.urlencode(
                {"digest": digest}
            )
            status, _, _ = http("PUT", location, body, "application/octet-stream")
            assert status == 201
        manifest_bytes = archive.extractfile(
            "blobs/sha256/" + descriptor["digest"].split(":")[1]
        ).read()
        status, headers, _ = http(
            "PUT",
            REPOSITORY + "/manifests/poc-20261116",
            manifest_bytes,
            descriptor["mediaType"],
        )
        assert status == 201
        status, _, pulled = http(
            "GET",
            REPOSITORY + "/manifests/" + descriptor["digest"],
            media_type=descriptor["mediaType"],
        )
        assert (
            status == 200
            and hashlib.sha256(pulled).hexdigest() == descriptor["digest"].split(":")[1]
        )
        manifest = json.loads(pulled)
        transferred = 0
        for blob in [manifest["config"], *manifest["layers"]]:
            status, _, body = http("GET", REPOSITORY + "/blobs/" + blob["digest"])
            assert (
                status == 200
                and hashlib.sha256(body).hexdigest() == blob["digest"].split(":")[1]
            )
            transferred += len(body)
        report["roundTrip"] = {
            "manifestDigest": descriptor["digest"],
            "verifiedBlobBytes": transferred,
            "manifestByDigestVerified": True,
        }
    report["workloadCredentials"] = (
        "No registry or parent provider credential was delivered to the built workload; trusted management drove this local round trip."
    )
finally:
    report["cleanup"] = remove_container(IDENTIFIER)
    command(["nft", "delete", "table", "inet", "nmt_poc_registry_20261116"])
    command(["ip", "netns", "delete", NAMESPACE])
    command(["ip", "link", "delete", "nreg-host"])
    command(["ip", "link", "delete", BRIDGE])
    save()

print(json.dumps(report))
