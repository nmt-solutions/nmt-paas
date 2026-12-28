"""Read-only capacity and ownership check before fresh network POC guests."""

import datetime
import json
import os
import pathlib
import shutil
import subprocess
import tomllib

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
assert pathlib.Path("/opt/kata/OWNED_BY_NMT_POC_20261116").is_file()
memory = {
    line.split(":", 1)[0]: int(line.split()[1]) * 1024
    for line in pathlib.Path("/proc/meminfo").read_text().splitlines()
    if line.startswith(("MemTotal:", "MemAvailable:"))
}
vmm = {"owned": 0, "other": 0}
for path in pathlib.Path("/proc").iterdir():
    if not path.name.isdigit():
        continue
    try:
        arguments = (path / "cmdline").read_bytes().split(b"\0")
        executable = arguments[0].decode(errors="replace")
        if not any(
            kind in executable
            for kind in [
                "qemu-system",
                "virtiofsd",
                "containerd-shim-kata",
                "containerd-shim-nmt-pid",
            ]
        ):
            continue
        if (path / "stat").read_text().split()[2] == "Z":
            continue
        owned = b"nmt-poc-" in b" ".join(arguments)
        vmm["owned" if owned else "other"] += 1
    except (FileNotFoundError, ProcessLookupError):
        pass

unit = subprocess.run(
    [
        "systemctl",
        "show",
        "nmt-poc-20261116-containerd.service",
        "--property=LoadState,ActiveState,FragmentPath,ExecStart",
    ],
    capture_output=True,
    text=True,
    check=False,
)
configuration = tomllib.loads((ROOT / "containerd.toml").read_text())
assert configuration["root"] == str(ROOT / "containerd-root")
assert configuration["grpc"]["address"] == "/run/nmt-poc-20261116/containerd.sock"
kata_path = pathlib.Path(
    "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"
)
kata = tomllib.loads(kata_path.read_text())
disk_free = shutil.disk_usage(ROOT).free
reservation = 3 * (256000000 + 1024**3) + 256 * 1024**2
platform_floor = max(memory["MemTotal"] // 5, 2 * 1024**3)
report = {
    "checkedAt": datetime.datetime.now(datetime.UTC).isoformat(),
    "scope": "Read-only sample-host ownership/capacity check; no service or VM started",
    "kernel": os.uname().release,
    "logicalCpus": os.cpu_count(),
    "loadAverage": list(os.getloadavg()),
    "memory": memory,
    "diskAvailableBytes": disk_free,
    "vmmProcessCounts": vmm,
    "runtimeUnit": unit.stdout,
    "runtimeSocketExists": pathlib.Path(configuration["grpc"]["address"]).exists(),
    "kataNetworkModel": kata.get("runtime", {}).get("internetworking_model"),
    "threeGuestRamReservationBytes": reservation,
    "platformRamFloorBytes": platform_floor,
    "fitsWithoutOtherVms": memory["MemAvailable"] >= reservation + platform_floor
    and disk_free >= 10 * 1024**3
    and sum(vmm.values()) == 0,
}
(ROOT / "evidence/network-retest-preflight.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
