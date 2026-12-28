import hmac
import http.server
import json
import pathlib
import secrets
import subprocess
import sys

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
LAB = ROOT / "maas-lab"
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
UNIT = "nmt-poc-maas-target"
credential = ROOT / "secrets/virtual-bmc.token"


def active():
    result = subprocess.run(
        ["systemctl", "is-active", UNIT], capture_output=True, text=True, check=False
    )
    return result.returncode == 0


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_arguments):
        # Do not retain authorization headers or arbitrary request content.
        pass

    def do_GET(self):
        self.handle_request(False)

    def do_POST(self):
        self.handle_request(True)

    def handle_request(self, mutate):
        if (
            mutate
            and self.path.endswith("/on")
            and (LAB / "QUARANTINED_TARGET").is_file()
        ):
            self.send_error(409, "Target quarantined after failed sanitization")
            return
        if self.client_address[0] != "172.31.244.2" or not hmac.compare_digest(
            self.headers.get("Authorization", ""),
            "Bearer " + credential.read_text().strip(),
        ):
            self.send_error(403)
            return
        if self.path not in ["/target/query", "/target/on", "/target/off"]:
            self.send_error(404)
            return
        if mutate and self.path.endswith("/off"):
            subprocess.run(
                ["systemctl", "stop", UNIT], check=True, capture_output=True, timeout=45
            )
        if mutate and self.path.endswith("/on") and not active():
            subprocess.run(
                [
                    "systemd-run",
                    "--unit=" + UNIT,
                    "--collect",
                    "--property=MemoryMax=3G",
                    "--property=MemorySwapMax=0",
                    "--property=CPUQuota=150%",
                    "/usr/bin/qemu-system-x86_64",
                    "-name",
                    UNIT,
                    "-machine",
                    "q35,accel=kvm",
                    "-cpu",
                    "host",
                    "-smp",
                    "1",
                    "-m",
                    "2048",
                    "-bios",
                    "/usr/share/seabios/bios-256k.bin",
                    "-display",
                    "none",
                    "-serial",
                    "file:" + str(LAB / "target-serial.log"),
                    "-monitor",
                    "none",
                    "-qmp",
                    "unix:" + str(LAB / "target-qmp.sock") + ",server=on,wait=off",
                    "-drive",
                    "file=" + str(LAB / "target.qcow2") + ",format=qcow2,if=virtio",
                    "-boot",
                    "order=nc",
                    "-netdev",
                    "tap,id=fabric,ifname=nmaas-target,script=no,downscript=no",
                    "-device",
                    "e1000,netdev=fabric,mac=52:54:00:6e:6d:03,romfile=/usr/share/qemu/pxe-e1000.rom,bootindex=1",
                ],
                check=True,
                capture_output=True,
                timeout=30,
            )
        body = json.dumps({"status": "running" if active() else "stopped"}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    if "--serve" in sys.argv:
        http.server.HTTPServer(("172.31.244.1", 19090), Handler).serve_forever()
    else:
        if not credential.exists():
            credential.write_text(secrets.token_urlsafe(32))
            credential.chmod(0o600)
        else:
            subprocess.run(
                ["systemctl", "stop", "nmt-poc-maas-virtual-bmc"],
                check=True,
                capture_output=True,
            )
        destination = LAB / "virtual_bmc.py"
        destination.write_text(pathlib.Path(__file__).read_text())
        subprocess.run(
            [
                "systemd-run",
                "--unit=nmt-poc-maas-virtual-bmc",
                "--collect",
                "--property=MemoryMax=128M",
                "python3",
                str(destination),
                "--serve",
            ],
            check=True,
            capture_output=True,
        )
        print(
            json.dumps(
                {
                    "started": True,
                    "targetAllowlist": [UNIT],
                    "bind": "172.31.244.1:19090",
                }
            )
        )
