import json
import pathlib
import shlex
import subprocess
import time

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
CTR = [
    str(ROOT / "bin/ctr"),
    "--address",
    "/run/nmt-poc-20261116/containerd.sock",
    "--namespace",
    "nmt-poc-20261116",
]
CONFIG = "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"
report = {
    "cases": {},
    "topology": "disposable private dual-stack bridge; A1/A2 allowed by bridge ports, B isolated, host ingress denied",
}
bridge = "npocbr0"
table = "nmt_poc_20261116"
namespaces = ["npoc-a1", "npoc-a2", "npoc-b"]
ports = ["npoca1h", "npoca2h", "npocbh"]


def run(name, arguments, timeout=60, required=True):
    result = subprocess.run(
        arguments, capture_output=True, text=True, timeout=timeout, check=False
    )
    report["cases"][name] = {
        "exit": result.returncode,
        "stdout": result.stdout[-10000:],
        "stderr": result.stderr[-3000:],
    }
    (ROOT / "evidence/network-tests.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )
    if required and result.returncode:
        raise RuntimeError(name + " failed")
    return result


def guest(
    identifier, namespace, command, detach=False, image="docker.io/library/alpine:3.23"
):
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


try:
    run("createBridge", ["ip", "link", "add", bridge, "type", "bridge"])
    run("bridgeIpv4", ["ip", "addr", "add", "172.31.240.1/28", "dev", bridge])
    run(
        "bridgeIpv6",
        ["ip", "-6", "addr", "add", "fd4e:4d54:706f:1::1/64", "dev", bridge],
    )
    run("bridgeUp", ["ip", "link", "set", bridge, "up"])
    for index, namespace in enumerate(namespaces):
        port = ports[index]
        peer = port[:-1] + "g"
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

    rules = ROOT / "poc-network.nft"
    rules.write_text("""
table bridge nmt_poc_20261116 {
    chain forward {
        type filter hook forward priority -200; policy accept;
        iifname "npoca1h" oifname "npoca2h" counter accept
        iifname "npoca2h" oifname "npoca1h" counter accept
        iifname { "npoca1h", "npoca2h", "npocbh" } counter drop
        oifname { "npoca1h", "npoca2h", "npocbh" } counter drop
    }
}
table inet nmt_poc_20261116 {
    chain input {
        type filter hook input priority -200; policy accept;
        iifname "npocbr0" counter drop
    }
    chain forward {
        type filter hook forward priority -200; policy accept;
        iifname "npocbr0" counter drop
        oifname "npocbr0" counter drop
    }
}
""")
    run("applyOwnedFirewall", ["nft", "-f", str(rules)])
    server = "exec node -e " + shlex.quote(
        "require('node:http').createServer((request,response) => response.end('project-private-ok\\n')).listen(8080,'::')"
    )
    run(
        "startAllowedServer",
        guest(
            "nmt-poc-net-a1",
            namespaces[0],
            server,
            detach=True,
            image="docker.io/library/node:26.13.0-bookworm-slim",
        ),
        timeout=90,
    )
    run(
        "startForeignServer",
        guest(
            "nmt-poc-net-b",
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
            "nmt-poc-net-a1",
            "node",
            "-e",
            "console.log(require('node:fs').readFileSync('/proc/net/tcp6','utf8'))",
        ],
        required=False,
    )
    time.sleep(2)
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
    run(
        "allowedAndDeniedGuestPaths",
        guest("nmt-poc-net-a2", namespaces[1], client),
        timeout=110,
        required=False,
    )
    run("bridgeFirewallCounters", ["nft", "list", "table", "bridge", table])
    run("hostFirewallCounters", ["nft", "list", "table", "inet", table])
finally:
    for identifier in ["nmt-poc-net-a1", "nmt-poc-net-b", "nmt-poc-net-a2"]:
        run(
            "cleanupKill-" + identifier,
            CTR + ["tasks", "kill", "--signal", "SIGKILL", identifier],
            required=False,
        )
        run(
            "cleanupTask-" + identifier,
            CTR + ["tasks", "delete", "--force", identifier],
            required=False,
        )
        run(
            "cleanupContainer-" + identifier,
            CTR + ["containers", "delete", identifier],
            required=False,
        )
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
