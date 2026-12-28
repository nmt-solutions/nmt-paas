"""Fresh owned dual-stack repro; preserve old evidence and prove guest cleanup."""

import argparse
import datetime
import ipaddress
import json
import pathlib
import shlex
import subprocess
import sys
import time
import uuid

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
sys.path.insert(0, str(ROOT))
from runtime_helpers import remove_container

CTR = [
    str(ROOT / "bin/ctr"),
    "--address",
    "/run/nmt-poc-20261116/containerd.sock",
    "--namespace",
    "nmt-poc-20261116",
]
CONFIG = "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
assert pathlib.Path("/opt/kata/OWNED_BY_NMT_POC_20261116").is_file()
suffix = uuid.uuid4().hex[:8]
parser = argparse.ArgumentParser()
parser.add_argument("--probe-only", action="store_true")
parser.add_argument("--guest-wait-seconds", type=int, default=0)
parser.add_argument("--wait-for-ipv6-ready", action="store_true")
arguments = parser.parse_args()
assert 0 <= arguments.guest_wait_seconds <= 10
report = {
    "checkedAt": datetime.datetime.now(datetime.UTC).isoformat(),
    "runId": suffix,
    "mode": "minimal allowed-connection probe"
    if arguments.probe_only
    else "full allow/deny matrix",
    "guestWaitSeconds": arguments.guest_wait_seconds,
    "waitForIpv6Ready": arguments.wait_for_ipv6_ready,
    "cases": {},
    "topology": "disposable private dual-stack bridge; A1/A2 allowed by bridge ports, B isolated, host ingress denied",
}
bridge = "nv6br" + suffix
table = "nmt_poc_v6_" + suffix
namespaces = ["nv6a1" + suffix, "nv6a2" + suffix, "nv6b" + suffix]
ports = ["nv6a1h" + suffix, "nv6a2h" + suffix, "nv6bh" + suffix]
identifiers = ["nmt-poc-net6-" + suffix + "-" + role for role in ["a1", "a2", "b"]]
if arguments.probe_only:
    namespaces = namespaces[:2]
    ports = ports[:2]
    identifiers = identifiers[:2]
port_set = ", ".join('"' + port + '"' for port in ports)
report["fixtures"] = {
    "bridge": bridge,
    "table": table,
    "namespaces": namespaces,
    "ports": ports,
    "containers": identifiers,
}
evidence_path = ROOT / "evidence/network-ipv6-retest.json"
runtime_start_attempted = False
verified_absent_containers = []

# Verify absence before entering cleanup: a collision must never make an
# unrelated pre-existing link, namespace, table or container ours to delete.
for name in [bridge, *ports, *(port + "g" for port in ports)]:
    result = subprocess.run(
        ["ip", "link", "show", "dev", name], capture_output=True, check=False
    )
    assert result.returncode != 0, "Generated network identity already exists"
for namespace in namespaces:
    assert not pathlib.Path("/run/netns", namespace).exists()
for family in ["bridge", "inet"]:
    result = subprocess.run(
        ["nft", "list", "table", family, table], capture_output=True, check=False
    )
    assert result.returncode != 0, "Generated firewall identity already exists"


def run(name, arguments, timeout=60, required=True):
    started = time.monotonic()
    result = subprocess.run(
        arguments, capture_output=True, text=True, timeout=timeout, check=False
    )
    report["cases"][name] = {
        "exit": result.returncode,
        "stdout": result.stdout[-10000:],
        "stderr": result.stderr[-3000:],
        "durationSeconds": round(time.monotonic() - started, 3),
    }
    evidence_path.write_text(json.dumps(report, indent=2) + "\n")
    if required and result.returncode:
        raise RuntimeError(name + " failed")
    return result


def ipv6_readiness(address):
    expected = ipaddress.IPv6Address(address).packed.hex()
    return """
expected_address='__EXPECTED__'
read uptime ignored < /proc/uptime
deadline=$(( ${uptime%%.*} + 10 ))
ready=0
polls=0
while [ "$polls" -lt 200 ]; do
    read uptime ignored < /proc/uptime
    if [ "${uptime%%.*}" -ge "$deadline" ]; then
        break
    fi
    while read current_address interface_index prefix_length scope flags device; do
        if [ "$current_address" != "$expected_address" ] || [ "$device" != eth0 ]; then
            continue
        fi
        if [ $(( 0x$flags & 8 )) -ne 0 ]; then
            echo 'ipv6-readiness=duplicate-address-failed'
            exit 52
        fi
        if [ $(( 0x$flags & 64 )) -eq 0 ]; then
            ready=1
        fi
    done < /proc/net/if_inet6
    if [ "$ready" -eq 1 ]; then
        break
    fi
    polls=$(( polls + 1 ))
    sleep 0.1
done
if [ "$ready" -ne 1 ]; then
    echo 'ipv6-readiness=deadline-exceeded'
    exit 53
fi
echo "ipv6-ready-after-polls=$polls"
""".replace("__EXPECTED__", expected)


def guest(
    identifier, namespace, command, detach=False, image="docker.io/library/alpine:3.23"
):
    if arguments.wait_for_ipv6_ready:
        address = "fd4e:4d54:706f:1::" + str(namespaces.index(namespace) + 2)
        command = ipv6_readiness(address) + "\n" + command
    return CTR + [
        "run",
        "--detach" if detach else "--rm",
        "--runtime",
        "io.containerd.kata.v2",
        "--runtime-config-path",
        CONFIG,
        "--with-ns",
        "network:/var/run/netns/" + namespace,
        "--memory-limit",
        "256000000",
        "--cpu-quota",
        "50000",
        "--cpu-period",
        "100000",
        image,
        identifier,
        "/bin/sh",
        "-c",
        command,
    ]


def server_ready(label, index):
    script = """
const fs = require("node:fs");
const http = require("node:http");

function read(address) {
  return new Promise((resolve, reject) => {
    const request = http.get({ hostname: address, port: 8080, path: "/" }, (response) => {
      let body = "";

      response.on("data", (chunk) => {
        body += chunk;
      });

      response.on("end", () => {
        if (response.statusCode === 200 && body === "project-private-ok\\n") {
          resolve();
        } else {
          reject(new Error("Unexpected fixture response"));
        }
      });
    });

    request.setTimeout(500, () => request.destroy(new Error("Fixture timeout")));
    request.on("error", reject);
  });
}

async function wait(address) {
  const deadline = Date.now() + 10000;

  while (Date.now() < deadline) {
    try {
      await read(address);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  throw new Error("Fixture did not become ready");
}

async function main() {
  await wait("__IPV4__");
  await wait("__IPV6__");
  console.log(JSON.stringify({
    bootId: fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(),
    localIpv4: true,
    localIpv6: true,
  }));
}

main().catch(() => process.exit(1));
"""
    script = script.replace("__IPV4__", "172.31.240." + str(index + 2))
    script = script.replace("__IPV6__", "fd4e:4d54:706f:1::" + str(index + 2))
    result = run(
        label,
        CTR
        + [
            "tasks",
            "exec",
            "--exec-id",
            label + "-" + suffix,
            identifiers[index],
            "node",
            "-e",
            script,
        ],
        timeout=25,
    )
    return json.loads(result.stdout)["bootId"]


try:
    active = subprocess.run(
        ["systemctl", "is-active", "--quiet", "nmt-poc-20261116-containerd.service"],
        check=False,
    )
    assert active.returncode != 0, (
        "Inspect existing runtime ownership before sharing it"
    )
    assert not pathlib.Path("/run/nmt-poc-20261116/containerd.sock").exists()
    runtime_start_attempted = True
    run(
        "startOwnedRuntime",
        [
            "systemd-run",
            "--unit=nmt-poc-20261116-containerd",
            "--collect",
            "--property=Delegate=yes",
            "--property=MemoryMax=10G",
            "--property=MemorySwapMax=0",
            "--property=CPUQuota=800%",
            "--property=TasksMax=1024",
            "--setenv=PATH="
            + str(ROOT / "bin")
            + ":/opt/kata/runtime-rs/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            str(ROOT / "bin/containerd"),
            "--config",
            str(ROOT / "containerd.toml"),
        ],
    )
    for attempt in range(30):
        if pathlib.Path("/run/nmt-poc-20261116/containerd.sock").exists():
            break
        time.sleep(0.2)
    assert pathlib.Path("/run/nmt-poc-20261116/containerd.sock").exists()
    run("cachedImageDigests", CTR + ["images", "ls"])
    for identifier in identifiers:
        result = subprocess.run(
            CTR + ["containers", "info", identifier], capture_output=True, check=False
        )
        assert result.returncode != 0, "Generated container identity already exists"
        verified_absent_containers.append(identifier)
    run("createBridge", ["ip", "link", "add", bridge, "type", "bridge"])
    run("bridgeIpv4", ["ip", "addr", "add", "172.31.240.1/28", "dev", bridge])
    run(
        "bridgeIpv6",
        ["ip", "-6", "addr", "add", "fd4e:4d54:706f:1::1/64", "dev", bridge],
    )
    run("bridgeUp", ["ip", "link", "set", bridge, "up"])
    for index, namespace in enumerate(namespaces):
        port = ports[index]
        peer = port + "g"
        run("namespace" + str(index), ["ip", "netns", "add", namespace])
        run(
            "veth" + str(index),
            ["ip", "link", "add", port, "type", "veth", "peer", "name", peer],
        )
        run("bridgePort" + str(index), ["ip", "link", "set", port, "master", bridge])
        run("portUp" + str(index), ["ip", "link", "set", port, "up"])
        run("movePeer" + str(index), ["ip", "link", "set", peer, "netns", namespace])
        net = ["ip", "-n", namespace]
        run("peerName" + str(index), net + ["link", "set", peer, "name", "eth0"])
        run(
            "disableFixtureDad" + str(index),
            [
                "ip",
                "netns",
                "exec",
                namespace,
                "sysctl",
                "-q",
                "-w",
                "net.ipv6.conf.eth0.accept_dad=0",
            ],
        )
        run(
            "peerIpv4" + str(index),
            net
            + ["addr", "add", "172.31.240." + str(index + 2) + "/28", "dev", "eth0"],
        )
        run(
            "peerIpv6" + str(index),
            net
            + [
                "-6",
                "addr",
                "add",
                "fd4e:4d54:706f:1::" + str(index + 2) + "/64",
                "dev",
                "eth0",
                "nodad",
            ],
        )
        run("peerUp" + str(index), net + ["link", "set", "eth0", "up"])
        run("loopbackUp" + str(index), net + ["link", "set", "lo", "up"])

    rules = ROOT / ("network-v6-" + suffix + ".nft")
    rules.write_text(f"""
table bridge {table} {{
    chain forward {{
        type filter hook forward priority -200; policy accept;
        iifname "{ports[0]}" oifname "{ports[1]}" counter accept
        iifname "{ports[1]}" oifname "{ports[0]}" counter accept
        iifname {{ {port_set} }} counter drop
        oifname {{ {port_set} }} counter drop
    }}
}}
table inet {table} {{
    chain input {{
        type filter hook input priority -200; policy accept;
        iifname "{bridge}" counter drop
    }}
    chain forward {{
        type filter hook forward priority -200; policy accept;
        iifname "{bridge}" counter drop
        oifname "{bridge}" counter drop
    }}
}}
""")
    run("applyOwnedFirewall", ["nft", "-f", str(rules)])
    server = "exec node -e " + shlex.quote(
        "require('node:http').createServer((request,response) => response.end('project-private-ok\\n')).listen(8080,'::')"
    )
    run(
        "startAllowedServer",
        guest(
            identifiers[0],
            namespaces[0],
            server,
            detach=True,
            image="docker.io/library/node:26.13.0-bookworm-slim",
        ),
        timeout=90,
    )
    if not arguments.probe_only:
        run(
            "startForeignServer",
            guest(
                identifiers[2],
                namespaces[2],
                server,
                detach=True,
                image="docker.io/library/node:26.13.0-bookworm-slim",
            ),
            timeout=90,
        )
    run(
        "serverNetwork",
        CTR
        + [
            "tasks",
            "exec",
            "--exec-id",
            "net-server-inspect",
            identifiers[0],
            "node",
            "-e",
            "console.log(require('node:fs').readFileSync('/proc/net/tcp6','utf8'))",
        ],
        required=False,
    )
    time.sleep(2)
    server_boot_ids = []
    if not arguments.probe_only:
        server_boot_ids = [
            server_ready("allowedServerReady", 0),
            server_ready("foreignServerReady", 2),
        ]
    client = """
set -u
allowed_failed=0
cat /proc/sys/kernel/random/boot_id
ip addr
ip route
ip -6 route
ping -c 1 -W 1 172.31.240.2 || true
printf 'allowed-ipv4='; wget -T 3 -q -O - http://172.31.240.2:8080/ || allowed_failed=1
printf 'allowed-ipv6='; wget -T 3 -q -O - 'http://[fd4e:4d54:706f:1::2]:8080/' || allowed_failed=1
for url in http://172.31.240.4:8080/ 'http://[fd4e:4d54:706f:1::4]:8080/' http://172.31.240.1:22/ 'http://[fd4e:4d54:706f:1::1]:22/' http://172.31.240.1:5432/ http://172.31.240.1:6379/ http://172.31.240.1:5240/ http://169.254.169.254/; do
    if wget -T 1 -q -O /dev/null "$url"; then echo "UNEXPECTED-ACCESS:$url"; exit 40; else echo "denied:$url"; fi
done
for target in /run/containerd/containerd.sock /var/run/docker.sock /dev/kvm /var/lib/nmt-poc/20261116-actual-host/secrets/pg-volume.key; do
    if [ -e "$target" ]; then echo "UNEXPECTED-HOST-PATH:$target"; exit 41; else echo "absent:$target"; fi
done
mkdir -p /tmp/mount-attempt
if mount -t proc proc /tmp/mount-attempt 2>/dev/null; then echo UNEXPECTED-MOUNT-AUTHORITY; exit 42; else echo denied:arbitrary-mount; fi
test "$allowed_failed" -eq 0
"""
    if arguments.probe_only:
        client = """
set -u
ip -6 addr
ip -6 route
printf 'allowed-ipv4='
if ! wget -T 3 -q -O - http://172.31.240.2:8080/; then
    exit 50
fi
printf 'allowed-ipv6='
wget -T 3 -q -O - 'http://[fd4e:4d54:706f:1::2]:8080/'
"""
    if arguments.guest_wait_seconds:
        client = "sleep " + str(arguments.guest_wait_seconds) + "\n" + client
    run(
        "allowedAndDeniedGuestPaths",
        guest(identifiers[1], namespaces[1], client),
        timeout=110,
        required=False,
    )
    if not arguments.probe_only:
        client_output = report["cases"]["allowedAndDeniedGuestPaths"]["stdout"]
        client_boot_ids = []
        for line in client_output.splitlines():
            try:
                client_boot_ids.append(str(uuid.UUID(line)))
            except ValueError:
                pass
        assert len(client_boot_ids) == 1
        report["guestBootIds"] = [*server_boot_ids, *client_boot_ids]
        assert len(set(report["guestBootIds"])) == 3
        if arguments.wait_for_ipv6_ready:
            blocked = run(
                "missingAddressBlocksPayload",
                CTR
                + [
                    "tasks",
                    "exec",
                    "--exec-id",
                    "missing-address-" + suffix,
                    identifiers[0],
                    "/bin/sh",
                    "-c",
                    ipv6_readiness("fd4e:4d54:706f:1::dead")
                    + "\necho UNEXPECTED-PAYLOAD",
                ],
                timeout=15,
                required=False,
            )
            assert blocked.returncode == 53
            assert "UNEXPECTED-PAYLOAD" not in blocked.stdout
    run("bridgeFirewallCounters", ["nft", "list", "table", "bridge", table])
    run("hostFirewallCounters", ["nft", "list", "table", "inet", table])
finally:
    for identifier in verified_absent_containers:
        report["cases"]["fence-" + identifier] = remove_container(identifier)
        evidence_path.write_text(json.dumps(report, indent=2) + "\n")
    for family in ["bridge", "inet"]:
        run(
            "cleanupFirewall-" + family,
            ["nft", "delete", "table", family, table],
            required=False,
        )
    for namespace in namespaces:
        run(
            "cleanupNamespace-" + namespace,
            ["ip", "netns", "delete", namespace],
            required=False,
        )
    for port in ports:
        run("cleanupPort-" + port, ["ip", "link", "delete", port], required=False)
    run("cleanupBridge", ["ip", "link", "delete", bridge], required=False)
    if runtime_start_attempted:
        run(
            "stopOwnedRuntime",
            ["systemctl", "stop", "nmt-poc-20261116-containerd.service"],
            required=False,
        )
    report["networkStatus"] = (
        "PASS"
        if report["cases"].get("allowedAndDeniedGuestPaths", {}).get("exit") == 0
        else "FAIL"
    )
    report["cleanup"] = {
        "allGuestTerminationProved": all(
            report["cases"]["fence-" + identifier]["terminationProved"]
            for identifier in verified_absent_containers
        ),
        "runtimeSocketRemoved": not pathlib.Path(
            "/run/nmt-poc-20261116/containerd.sock"
        ).exists(),
        "ownedNamespacePathsRemoved": all(
            not pathlib.Path("/run/netns", namespace).exists()
            for namespace in namespaces
        ),
        "ownedLinksRemoved": all(
            subprocess.run(
                ["ip", "link", "show", "dev", name], capture_output=True, check=False
            ).returncode
            != 0
            for name in [bridge, *ports]
        ),
        "ownedTablesRemoved": all(
            subprocess.run(
                ["nft", "list", "table", family, table],
                capture_output=True,
                check=False,
            ).returncode
            != 0
            for family in ["bridge", "inet"]
        ),
    }
    evidence_path.write_text(json.dumps(report, indent=2) + "\n")

print(
    json.dumps(
        {
            key: value
            for key, value in report["cases"].items()
            if key
            in [
                "serverNetwork",
                "allowedAndDeniedGuestPaths",
                "bridgeFirewallCounters",
                "hostFirewallCounters",
            ]
        }
    )
)
print(
    json.dumps({"networkStatus": report["networkStatus"], "cleanup": report["cleanup"]})
)
raise SystemExit(
    0 if report["networkStatus"] == "PASS" and all(report["cleanup"].values()) else 1
)
