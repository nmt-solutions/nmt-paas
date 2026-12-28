"""Build a separate experimental PID fix; never replace installed Kata files."""

import argparse
import datetime
import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import sys
import urllib.request

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
DIRECTORY = ROOT / "pid-candidate-20261117"
SOURCE_COMMIT = "03cf2ec06a5d302f23af811744f6bcea49988bfb"
UNIT = "nmt-poc-pid-build-20261117.service"
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
parser = argparse.ArgumentParser()
parser.add_argument("--worker", action="store_true")
parser.add_argument("--resume", action="store_true")
arguments = parser.parse_args()

if not arguments.worker:
    if arguments.resume:
        assert (DIRECTORY / "OWNED_BY_NMT_POC").read_text().strip() == SOURCE_COMMIT
        previous = json.loads((ROOT / "evidence/native-pid-build.json").read_text())
        assert previous["status"] == "FAIL"
        assert (
            subprocess.run(
                ["systemctl", "is-active", "--quiet", UNIT], check=False
            ).returncode
            != 0
        )
    else:
        assert not DIRECTORY.exists(), "Inspect the existing candidate before resuming"
    assert shutil.disk_usage(ROOT).free > 40 * 1024**3
    memory = {
        line.split(":", 1)[0]: int(line.split()[1]) * 1024
        for line in pathlib.Path("/proc/meminfo").read_text().splitlines()
        if line.startswith("MemAvailable:")
    }
    assert memory["MemAvailable"] > 12 * 1024**3
    assert not pathlib.Path("/run/nmt-poc-20261116/containerd.sock").exists()
    if not arguments.resume:
        DIRECTORY.mkdir()
        (DIRECTORY / "OWNED_BY_NMT_POC").write_text(SOURCE_COMMIT + "\n")
    worker = DIRECTORY / "build.py"
    worker.write_text(pathlib.Path(__file__).read_text())
    worker_arguments = [sys.executable, str(worker), "--worker"]
    if arguments.resume:
        worker_arguments.append("--resume")
    subprocess.run(
        [
            "systemd-run",
            "--unit=" + UNIT,
            "--collect",
            "--property=MemoryMax=8G",
            "--property=MemorySwapMax=0",
            "--property=CPUQuota=600%",
            "--property=TasksMax=512",
            "--property=RuntimeMaxSec=2400",
            "--property=StandardOutput=append:" + str(DIRECTORY / "worker.log"),
            "--property=StandardError=append:" + str(DIRECTORY / "worker.log"),
        ]
        + worker_arguments,
        check=True,
        capture_output=True,
    )
    print(json.dumps({"started": True, "unit": UNIT, "candidate": str(DIRECTORY)}))
    raise SystemExit(0)

assert (DIRECTORY / "OWNED_BY_NMT_POC").read_text().strip() == SOURCE_COMMIT
report_path = ROOT / "evidence/native-pid-build.json"
report = {
    "startedAt": datetime.datetime.now(datetime.UTC).isoformat(),
    "status": "RUNNING",
    "sourceCommit": SOURCE_COMMIT,
    "sourceTag": "4.3.1",
    "originalRuntimeReplaced": False,
    "steps": {},
}
if arguments.resume:
    report = json.loads(report_path.read_text())
    report["status"] = "RUNNING"
    report.pop("finishedAt", None)
    report.pop("error", None)
    report.pop("errorClass", None)
environment = dict(os.environ)
environment.update(
    {
        "CARGO_HOME": str(DIRECTORY / "cargo"),
        "RUSTUP_HOME": str(DIRECTORY / "rustup"),
        "RUSTUP_TOOLCHAIN": "1.97.0",
        "CARGO_BUILD_JOBS": "4",
        "CARGO_PROFILE_RELEASE_LTO": "false",
        "CARGO_PROFILE_RELEASE_DEBUG": "0",
        "CARGO_INCREMENTAL": "0",
        "DEBIAN_FRONTEND": "noninteractive",
        "PATH": str(DIRECTORY / "cargo/bin")
        + ":/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    }
)


def save():
    report_path.write_text(json.dumps(report, indent=2) + "\n")


def run(label, command, timeout=1200, cwd=None):
    if arguments.resume and report["steps"].get(label, {}).get("exit") == 0:
        return
    report["currentStep"] = label
    save()
    log = DIRECTORY / (label + ".log")
    if log.exists():
        previous = DIRECTORY / (label + "-initial-attempt.log")
        assert not previous.exists()
        log.rename(previous)
        report.setdefault("previousAttempts", []).append(
            {"step": label, **report["steps"][label]}
        )
    with log.open("w") as output:
        result = subprocess.run(
            command,
            cwd=cwd,
            env=environment,
            stdout=output,
            stderr=subprocess.STDOUT,
            timeout=timeout,
            check=False,
        )
    report["steps"][label] = {
        "exit": result.returncode,
        "tail": log.read_text(errors="replace")[-5000:],
    }
    save()
    assert result.returncode == 0, label + " failed"


try:
    save()
    # Verify the pinned toolchain exists before adding any compiler packages.
    base = "https://static.rust-lang.org/"
    with urllib.request.urlopen(
        base + "dist/channel-rust-1.97.0.toml", timeout=30
    ) as response:
        manifest = response.read()
    (DIRECTORY / "rust-channel.toml").write_bytes(manifest)
    report["rustChannelSha256"] = hashlib.sha256(manifest).hexdigest()
    installer_url = base + "rustup/dist/x86_64-unknown-linux-gnu/rustup-init"
    with urllib.request.urlopen(installer_url + ".sha256", timeout=30) as response:
        expected = response.read().decode().split()[0]
    installer = DIRECTORY / "rustup-init"
    with urllib.request.urlopen(installer_url, timeout=60) as response:
        installer.write_bytes(response.read())
    assert hashlib.sha256(installer.read_bytes()).hexdigest() == expected
    report["rustupInstallerSha256"] = expected
    installer.chmod(0o700)
    run(
        "installBuildPrerequisites",
        [
            "apt-get",
            "-q",
            "-y",
            "--no-install-recommends",
            "install",
            "git",
            "build-essential",
            "clang",
            "libclang-dev",
            "protobuf-compiler",
            "libseccomp-dev",
            "libssl-dev",
            "libudev-dev",
            "libcap-dev",
            "libpci-dev",
            "cmake",
            "libelf-dev",
        ],
        timeout=600,
    )
    run(
        "installIsolatedRust",
        [
            str(installer),
            "-y",
            "--no-modify-path",
            "--profile",
            "minimal",
            "--default-toolchain",
            "1.97.0",
        ],
        timeout=600,
    )
    source = DIRECTORY / "source"
    run(
        "clonePinnedSource",
        [
            "git",
            "clone",
            "--depth",
            "1",
            "--branch",
            "4.3.1",
            "https://github.com/kata-containers/kata-containers.git",
            str(source),
        ],
        timeout=300,
    )
    commit = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=source, text=True
    ).strip()
    assert commit == SOURCE_COMMIT
    container = (
        source
        / "src/runtime-rs/crates/runtimes/virt_container/src/container_manager/container.rs"
    )
    protocol = source / "src/libs/protocols/src/trans.rs"
    replacements = [
        (container, "                resource.set_pids(None);\n", ""),
        (
            protocol,
            "        if !resources.has_Pids() {",
            "        if resources.has_Pids() {",
        ),
    ]
    previous_source_changes = report.get("sourceChanges", [])
    report["sourceChanges"] = []
    for path, before, after in replacements:
        original = path.read_text()
        if arguments.resume:
            expected = next(
                entry
                for entry in previous_source_changes
                if entry["path"] == str(path.relative_to(source))
            )
            assert (
                hashlib.sha256(original.encode()).hexdigest()
                == expected["candidateSha256"]
            )
            report["sourceChanges"].append(expected)
            continue
        assert original.count(before) == 1
        changed = original.replace(before, after)
        path.write_text(changed)
        report["sourceChanges"].append(
            {
                "path": str(path.relative_to(source)),
                "originalSha256": hashlib.sha256(original.encode()).hexdigest(),
                "candidateSha256": hashlib.sha256(changed.encode()).hexdigest(),
            }
        )
    patch = subprocess.check_output(["git", "diff", "--no-ext-diff"], cwd=source)
    (DIRECTORY / "candidate.patch").write_bytes(patch)
    report["patchSha256"] = hashlib.sha256(patch).hexdigest()
    save()
    run("rustVersion", [str(DIRECTORY / "cargo/bin/rustc"), "--version"])
    run(
        "generateRuntimeConfiguration",
        [
            "make",
            "-C",
            str(source / "src/runtime-rs"),
            "crates/shim/src/config.rs",
            "PREFIX=/opt/kata",
            "PREFIXDEPS=/opt/kata",
            "HYPERVISOR=qemu",
            "USE_BUILTIN_DB=false",
        ],
    )
    run(
        "generateAgentVersion",
        ["make", "-C", str(source / "src/agent"), "src/version.rs"],
    )
    run(
        "buildRuntime",
        [
            "cargo",
            "build",
            "--locked",
            "--release",
            "-p",
            "runtime-rs",
            "--bin",
            "containerd-shim-kata-v2",
        ],
        cwd=source,
    )
    run(
        "buildAgent",
        [
            "cargo",
            "build",
            "--locked",
            "--release",
            "-p",
            "kata-agent",
            "--features",
            "seccomp",
        ],
        cwd=source,
    )
    report["binaries"] = {}
    for name in ["containerd-shim-kata-v2", "kata-agent"]:
        path = source / "target/release" / name
        assert path.is_file()
        report["binaries"][name] = {
            "path": str(path),
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "size": path.stat().st_size,
        }
    report["status"] = "BUILT_NOT_RUNTIME_VALIDATED"
except Exception as error:
    report["status"] = "FAIL"
    report["errorClass"] = type(error).__name__
    report["error"] = str(error)[:1000]
    raise
finally:
    report["finishedAt"] = datetime.datetime.now(datetime.UTC).isoformat()
    save()
