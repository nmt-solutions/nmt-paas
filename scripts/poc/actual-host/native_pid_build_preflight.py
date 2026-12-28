"""Read-only prerequisites for an isolated patched runtime/agent experiment."""

import json
import pathlib
import shutil
import subprocess
import tomllib

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
configuration = tomllib.loads(
    pathlib.Path(
        "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"
    ).read_text()
)
report = {"tools": {}, "bootArtifacts": {}}
for name in ["git", "cargo", "rustc", "gcc", "musl-gcc", "pkg-config", "debugfs"]:
    executable = shutil.which(name)
    result = None
    if executable:
        result = subprocess.run(
            [executable, "--version"], capture_output=True, text=True, check=False
        )
    report["tools"][name] = {
        "available": executable is not None,
        "version": (result.stdout + result.stderr)[:500] if result else None,
    }
for name in ["image", "initrd", "kernel", "kernel_params", "vm_rootfs_driver"]:
    value = configuration["hypervisor"]["qemu"].get(name)
    report["bootArtifacts"][name] = value
    if name in ["image", "initrd", "kernel"] and value:
        result = subprocess.run(
            ["file", value], capture_output=True, text=True, check=False
        )
        report["bootArtifacts"][name + "Type"] = result.stdout
(ROOT / "evidence/native-pid-build-preflight.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
