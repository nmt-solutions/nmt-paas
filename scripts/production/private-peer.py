#!/usr/bin/python3 -I
"""A two-address WireGuard link for the manager's TLS preflight."""
from ipaddress import IPv4Address, IPv4Network
from pathlib import Path
import os
import subprocess
import sys

CONFIG = Path("/etc/nmt/private-peer")
LINK = "nmt-peer"
TABLE = "nmt_peer"
PORT = "51946"
PRIVATE_RANGES = tuple(IPv4Network(cidr) for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))


def run(*args, data=None):
    result = subprocess.run(args, check=True, text=True, timeout=10, input=data,
                            stdout=subprocess.PIPE)
    return result.stdout.strip()


def policy(role, local, peer):
    # Only the VM can initiate the encrypted link, via QEMU's host gateway.
    # Neither system forwards traffic between the link and another network.
    host = role == "host"
    udp = f'iifname != "lo" udp dport {PORT} drop' if host else ""
    request = "tcp dport 443"
    response = "tcp sport 443 ct state established"
    inbound = response if host else request
    outbound = request if host else response
    return f"""
create table inet {TABLE}
table inet {TABLE} {{
    chain input {{
        type filter hook input priority -10; policy accept;
        {udp}
        ip daddr {local} iifname != "{LINK}" drop
        iifname "{LINK}" ip saddr {peer} ip daddr {local} {inbound} accept
        iifname "{LINK}" drop
    }}
    chain output {{
        type filter hook output priority -10; policy accept;
        oifname "{LINK}" ip saddr {local} ip daddr {peer} {outbound} accept
        oifname "{LINK}" drop
    }}
    chain forward {{
        type filter hook forward priority -10; policy accept;
        iifname "{LINK}" drop
        oifname "{LINK}" drop
    }}
}}
"""


def up(role):
    local = IPv4Address((CONFIG / "local").read_text().strip())
    peer = IPv4Address((CONFIG / "peer").read_text().strip())
    if local == peer or not all(any(ip in block for block in PRIVATE_RANGES) for ip in (local, peer)):
        raise ValueError("Expected distinct private peer addresses")
    public = (CONFIG / "peer.pub").read_text().strip()
    # Never reuse or replace an unrelated interface, route or firewall table.
    if run("ip", "route", "show", "exact", str(peer) + "/32"):
        raise RuntimeError("The peer address already has a route")
    run("ip", "link", "add", LINK, "type", "wireguard")
    installed = False
    try:
        run("nft", "-f", "-", data=policy(role, local, peer))
        installed = True
        # Ubuntu confines wg to its own directory for private key reads.
        settings = ["wg", "set", LINK, "private-key", "/etc/wireguard/nmt-peer.key"]
        if role == "host":
            settings.extend(["listen-port", PORT])
        settings.extend(["peer", public, "allowed-ips", str(peer) + "/32"])
        if role == "vm":
            settings.extend(["endpoint", "10.0.2.2:" + PORT, "persistent-keepalive", "25"])
        run(*settings)
        run("ip", "addr", "add", str(local) + "/32", "dev", LINK)
        run("ip", "link", "set", LINK, "mtu", "1380", "up")
        run("ip", "route", "add", str(peer) + "/32", "dev", LINK, "src", str(local))
    except BaseException:
        run("ip", "link", "del", LINK)
        if installed:
            run("nft", "delete", "table", "inet", TABLE)
        raise


def serve():
    # A successful handshake is the entire protocol. No HTTP or application
    # data, customer credentials or source broker methods are served here.
    import socket
    import ssl

    credentials = Path(os.environ["CREDENTIALS_DIRECTORY"])
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.minimum_version = ssl.TLSVersion.TLSv1_3
    tls.load_cert_chain(credentials / "peer.crt", credentials / "peer.key")
    address = (credentials / "address").read_text().strip()
    with socket.create_server((address, 443), family=socket.AF_INET, backlog=8) as listener:
        while True:
            client, _ = listener.accept()
            with client:
                client.settimeout(2)
                try:
                    with tls.wrap_socket(client, server_side=True) as session:
                        # Send close_notify even when the client sends no data.
                        session.unwrap().close()
                except OSError:
                    continue


if __name__ == "__main__":
    if sys.argv[1:] == ["serve"]:
        serve()
    elif sys.argv[1:] in (["up", "vm"], ["up", "host"]):
        up(sys.argv[2])
    else:
        raise SystemExit("Expected up host, up vm or serve")
