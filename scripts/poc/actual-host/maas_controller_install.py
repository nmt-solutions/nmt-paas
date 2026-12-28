import json
import os
import pathlib
import secrets
import socket
import subprocess

PRIMARY_ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")


def main():
    if (PRIMARY_ROOT / "OWNED_BY_NMT_POC").is_file():
        staged = PRIMARY_ROOT / "maas-lab/install_controller.py"
        staged.write_text(pathlib.Path(__file__).read_text())
        print(json.dumps({"stagedForDisposableController": True}))
        return

    # Refuse to install a controller on the supplied physical host. This branch
    # runs only inside the cloud-init VM created by maas_lab_host_setup.py.
    assert os.geteuid() == 0
    assert socket.gethostname() == "nmt-poc-maas-controller"
    assert (
        pathlib.Path("/var/lib/cloud/data/instance-id").read_text().strip()
        == "nmt-poc-maas-controller"
    )
    assert 'VERSION_ID="24.04"' in pathlib.Path("/etc/os-release").read_text()
    root = pathlib.Path("/root/nmt-poc-maas-controller")
    root.mkdir(mode=0o700)
    database_password = secrets.token_urlsafe(32)
    administrator_password = secrets.token_urlsafe(32)
    (root / "db-password").write_text(database_password)
    (root / "admin-password").write_text(administrator_password)
    report = {"scope": "disposable Ubuntu 24.04 MAAS controller VM", "cases": {}}

    def run(name, arguments, input_value=None, timeout=600, required=True):
        environment = os.environ.copy()
        environment["DEBIAN_FRONTEND"] = "noninteractive"
        result = subprocess.run(
            arguments,
            input=input_value,
            capture_output=True,
            text=True,
            timeout=timeout,
            env=environment,
            check=False,
        )
        output = (result.stdout + result.stderr)[-5000:]
        for value in [database_password, administrator_password]:
            output = output.replace(value, "<REDACTED>")
        report["cases"][name] = {"exit": result.returncode, "output": output}
        (root / "report.json").write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps({"stage": name, "exit": result.returncode}), flush=True)
        if required and result.returncode:
            raise RuntimeError(name + " failed")
        return result

    run(
        "stopConflictingControllerTimeService",
        ["systemctl", "disable", "--now", "systemd-timesyncd"],
        required=False,
    )
    run("aptUpdate", ["apt-get", "-q", "update"])
    run(
        "installControllerDependencies",
        [
            "apt-get",
            "-q",
            "-y",
            "--no-install-recommends",
            "install",
            "postgresql-16",
            "iptables",
            "python3-requests",
        ],
    )
    run(
        "installMaasSnap",
        ["snap", "install", "maas", "--channel=3.7/stable"],
        timeout=900,
    )
    sql = (
        "CREATE USER maas WITH ENCRYPTED PASSWORD '"
        + database_password
        + "';\nCREATE DATABASE maas OWNER maas;\n"
    )
    run(
        "createControllerDatabase",
        ["sudo", "-u", "postgres", "psql", "-v", "ON_ERROR_STOP=1"],
        input_value=sql,
    )
    uri = "postgres://maas:" + database_password + "@127.0.0.1/maas"
    run(
        "initializeController",
        [
            "/snap/bin/maas",
            "init",
            "region+rack",
            "--maas-url",
            "http://172.31.244.2:5240/MAAS",
            "--database-uri",
            uri,
        ],
        input_value="\n",
        timeout=900,
    )
    run(
        "createLabAdministrator",
        [
            "/snap/bin/maas",
            "createadmin",
            "--username",
            "pocadmin",
            "--email",
            "pocadmin@localhost",
        ],
        input_value=administrator_password + "\n" + administrator_password + "\n",
        timeout=120,
    )
    key = subprocess.run(
        ["/snap/bin/maas", "apikey", "--username", "pocadmin"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    (root / "apikey").write_text(key)
    for file in ["db-password", "admin-password", "apikey"]:
        (root / file).chmod(0o600)
    run("controllerVersion", ["/snap/bin/maas", "--version"])
    run("controllerServices", ["/snap/bin/maas", "status"])
    run("enableLabGuestRouting", ["sysctl", "-q", "-w", "net.ipv4.ip_forward=1"])
    run(
        "privateLabNat",
        [
            "iptables",
            "-t",
            "nat",
            "-A",
            "POSTROUTING",
            "-s",
            "172.31.244.0/24",
            "-o",
            "wan0",
            "-j",
            "MASQUERADE",
        ],
    )
    report["apiKeyStoredPrivately"] = True
    report["apiUrl"] = "http://172.31.244.2:5240/MAAS/api/2.0/"
    (root / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({"controllerInstalled": True, "apiKeyStoredPrivately": True}))


if __name__ == "__main__":
    main()
