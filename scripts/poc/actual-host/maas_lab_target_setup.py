import json
import sys

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host/maas-lab")
from maas_api import ROOT, api

report = {
    "scope": "only the isolated controller and one agent-created virtual target",
    "cases": {},
}


def run(name, path, method="GET", values=None):
    if path == "ipranges/" and method == "POST":
        status, ranges = api("ipranges/")
        assert status == 200
        if any(
            item["start_ip"] == values["start_ip"]
            and item["end_ip"] == values["end_ip"]
            for item in ranges
        ):
            return None
    status, body = api(path, method, values)
    safe_body = body
    if name == "createTarget" and isinstance(body, dict):
        safe_body = {
            key: body.get(key)
            for key in [
                "system_id",
                "hostname",
                "status_name",
                "architecture",
                "power_type",
            ]
        }
    report["cases"][name] = {"httpStatus": status, "value": safe_body}
    (ROOT / "evidence/maas-target-setup.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )
    assert status < 300, name + ": " + str(status)
    return body


racks = run("racks", "rackcontrollers/")
assert len(racks) == 1 and racks[0]["hostname"] == "nmt-poc-maas-controller"
subnets = run("subnets", "subnets/")
subnet = next(value for value in subnets if value["cidr"] == "172.31.244.0/24")
run(
    "setLabGateway",
    f"subnets/{subnet['id']}/",
    "PUT",
    {"gateway_ip": "172.31.244.2", "dns_servers": "172.31.244.2"},
)
run(
    "reserveHostAddress",
    "ipranges/",
    "POST",
    {
        "type": "reserved",
        "start_ip": "172.31.244.1",
        "end_ip": "172.31.244.10",
        "subnet": subnet["id"],
        "comment": "NMT POC management only",
    },
)
run(
    "createDhcpRange",
    "ipranges/",
    "POST",
    {
        "type": "dynamic",
        "start_ip": "172.31.244.100",
        "end_ip": "172.31.244.150",
        "subnet": subnet["id"],
    },
)
run(
    "enablePrivateDhcp",
    "fabrics/0/vlans/0/",
    "PUT",
    {"dhcp_on": "true", "primary_rack": racks[0]["system_id"]},
)
run(
    "defaultOs",
    "maas/?op=set_config",
    "POST",
    {"name": "default_distro_series", "value": "noble"},
)
run(
    "commissioningOs",
    "maas/?op=set_config",
    "POST",
    {"name": "commissioning_distro_series", "value": "noble"},
)
public_key = (ROOT / "secrets/maas-lab-ssh.pub").read_text().strip()
run("registerLabSshKey", "account/prefs/sshkeys/", "POST", {"key": public_key})
machines = run("existingMachines", "machines/")
assert not machines
power = {
    "power_on_uri": "http://172.31.244.1:19090/target/on",
    "power_off_uri": "http://172.31.244.1:19090/target/off",
    "power_query_uri": "http://172.31.244.1:19090/target/query",
    "power_token": (ROOT / "secrets/virtual-bmc.token").read_text().strip(),
}
machine = run(
    "createTarget",
    "machines/",
    "POST",
    {
        "architecture": "amd64/generic",
        "mac_addresses": "52:54:00:6e:6d:03",
        "hostname": "nmt-poc-maas-target",
        "description": "OWNED_BY_NMT_POC; disposable; physical sample host is excluded",
        "power_type": "webhook",
        "power_parameters": json.dumps(power),
    },
)
(ROOT / "maas-lab/target-system-id").write_text(machine["system_id"])
print(
    json.dumps(
        {
            "systemId": machine["system_id"],
            "status": machine["status_name"],
            "apiUrl": "http://172.31.244.2:5240/MAAS/api/2.0/",
        }
    )
)
