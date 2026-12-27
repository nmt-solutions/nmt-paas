import errno
import hashlib
import io
import json
import os
import runpy
import subprocess
import tarfile
import tempfile
import tomllib
import unittest
from pathlib import Path
from unittest.mock import patch

import host
import prepare_runtime
import canary


class CanaryTest(unittest.TestCase):
    def test_failed_guest_limit_check_never_publishes_pids(self):
        identities = {"shim": "11", "qemu": "12"}
        with tempfile.TemporaryDirectory() as folder, patch.object(canary, "RUN", Path(folder)):
            with patch.object(canary, "identities", return_value=identities), \
                    patch.object(canary, "running", return_value=True), \
                    patch.object(canary, "ctr", side_effect=subprocess.CalledProcessError(1, "ctr")) as ctr:
                with self.assertRaises(subprocess.CalledProcessError):
                    canary.monitor(None)
                self.assertEqual(ctr.call_args.args[-3:], ("nmt-preflight", "/check", "--verify-canary"))
                self.assertEqual(list(Path(folder).iterdir()), [])

    def test_probe_has_no_host_mount_or_customer_input(self):
        spec = canary.specification(Path("/guest"))
        self.assertTrue(spec["root"]["readonly"])
        self.assertEqual(spec["process"]["args"], ["/check", "--canary"])
        self.assertEqual(spec["process"]["user"]["uid"], 1000)
        self.assertTrue(spec["process"]["noNewPrivileges"])
        self.assertFalse(any(spec["process"]["capabilities"].values()))
        self.assertFalse(any(mount["type"] == "bind" for mount in spec["mounts"]))
        self.assertIn({"type": "network"}, spec["linux"]["namespaces"])
        self.assertEqual(spec["linux"]["cgroupsPath"], "/sandbox")

    def test_existing_container_is_never_claimed(self):
        with patch.object(canary, "SOCKET") as socket, patch.object(canary, "ctr") as ctr:
            socket.is_socket.return_value = True
            ctr.return_value = "nmt-preflight\n"
            with self.assertRaisesRegex(RuntimeError, "existing canary"):
                canary.supervise(None)
            ctr.assert_called_once_with("containers", "list", "--quiet")

    def test_lost_identity_withdraws_both_markers(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(canary, "RUN", Path(folder)):
            first = {"shim": "11", "qemu": "12"}
            second = {"shim": "11", "qemu": "13"}
            with patch.object(canary, "identities", side_effect=[first, first, second]), \
                    patch.object(canary, "running", return_value=True), \
                    patch.object(canary, "ctr"), \
                    patch.object(canary.threading, "Event") as stopping:
                stopping.wait.return_value = False
                with self.assertRaisesRegex(RuntimeError, "changed identity"):
                    canary.monitor(stopping)
                self.assertEqual(list(Path(folder).iterdir()), [])

    def test_canary_daemon_isolated_and_delegated(self):
        unit = host.service("containerd", "/bin/containerd", None, "test")
        self.assertIn("Environment=PATH=/opt/nmt/bundle:", unit)
        self.assertEqual(host.BUNDLE["containerd-shim-kata-v2"], str(canary.SHIM))
        self.assertIn("ProtectControlGroups=private", unit)
        self.assertIn("PrivateNetwork=yes", unit)
        self.assertIn("DelegateSubgroup=control", unit)
        self.assertIn("LimitNOFILE=1024", unit)
        self.assertIn("TasksMax=128", unit)
        self.assertIn("Requires=nmt-production-containerd.service",
                      host.service("canary", "/bin/check", "containerd", "test"))


class ReviewInputsTest(unittest.TestCase):
    def test_runtime_base_keeps_the_inventory_of_all_supplied_os_packages(self):
        builder = runpy.run_path(str(Path(__file__).with_name("stage-builder.py")))
        inventory = builder["os_inventory"]
        names = [b"nodejs-26", b"icu79-data-full", b"libicu79"]
        packages = [b"glibc", *names, b"busybox", b"npm-12"]
        installed = b"".join(b"P:" + item + b"\nV:1\n\n" for item in packages)
        world = b"".join(item + b"=1\n" for item in packages)
        self.assertEqual(inventory("usr/lib/apk/db/installed", installed),
                         b"P:glibc\nV:1\n\nP:busybox\nV:1\n\nP:npm-12\nV:1\n\n")
        self.assertEqual(inventory("etc/apk/world", world), b"glibc=1\nbusybox=1\nnpm-12=1\n")
        with self.assertRaises(ValueError):
            inventory("etc/apk/world", b"nodejs-26=1\n")

    def test_job_layer_preserves_the_sdk_path_and_guest_identity(self):
        builder = runpy.run_path(str(Path(__file__).with_name("stage-builder.py")))
        layer = builder["job_layer"]()
        self.assertEqual(layer, builder["job_layer"]())
        with tarfile.open(fileobj=io.BytesIO(layer)) as contents:
            self.assertEqual(contents.getnames(), ["usr/local/bin", "nmt", "usr/local/bin/node"])
            node = contents.getmember("usr/local/bin/node")
            self.assertTrue(node.issym())
            self.assertEqual(node.linkname, "../../bin/node")
            self.assertEqual(contents.getmember("usr/local/bin").uid, 0)
            output = contents.getmember("nmt")
            self.assertTrue(output.isdir())
            self.assertEqual((output.uid, output.gid, output.mode), (1000, 1000, 0o755))

    def test_guest_can_read_nested_build_context_under_private_umask(self):
        link = runpy.run_path(str(Path(__file__).with_name("build-link.py")))
        stream = io.BytesIO()
        for name in ("context/Dockerfile", "context/source/app/server.js", "secrets/NMT_CANARY"):
            link["send"](stream, {"name": name, "size": 1, "executable": False})
            stream.write(b"x")
        link["send"](stream, {"done": True})
        stream.seek(0)
        with tempfile.TemporaryDirectory() as folder, patch.object(os, "fchown", create=True):
            work = Path(folder)
            (work / "context").mkdir()
            (work / "secrets").mkdir()
            mask = os.umask(0o077)
            try:
                link["receive_inputs"](stream, work)
            finally:
                os.umask(mask)
            for name in ("context/source", "context/source/app"):
                self.assertEqual((work / name).stat().st_mode & 0o777, 0o755)
            self.assertEqual((work / "secrets/NMT_CANARY").stat().st_mode & 0o777, 0o400)

    def test_private_peer_only_permits_host_to_vm_tls(self):
        policy = runpy.run_path(str(Path(__file__).with_name("private-peer.py")))["policy"]
        for role, local, peer in (("host", "10.42.0.1", "10.42.0.2"),
                                  ("vm", "10.42.0.2", "10.42.0.1")):
            rules = policy(role, local, peer)
            self.assertIn(f'ip daddr {local} iifname != "nmt-peer" drop', rules)
            self.assertEqual(rules.count('iifname "nmt-peer" drop'), 2)
            self.assertEqual(rules.count('oifname "nmt-peer" drop'), 2)
            request = 'oifname' if role == "host" else 'iifname'
            self.assertIn(f'{request} "nmt-peer" ip saddr 10.42.0.1 ip daddr 10.42.0.2 tcp dport 443 accept', rules)
            self.assertIn('tcp sport 443 ct state established accept', rules)
            self.assertEqual('iifname != "lo" udp dport 51946 drop' in rules, role == "host")

    def test_uploaded_address_cannot_redirect_management_check(self):
        with tempfile.TemporaryDirectory() as name, patch.object(host, "CONFIG", Path(name)), \
                patch.object(host.socket, "create_connection") as connect:
            runtime = Path(name)
            peer = runtime / "private-peer"
            peer.mkdir()
            (peer / "peer").write_text("10.42.0.2\n")
            (runtime / "preflight.json").write_text('{"networkPeer":"10.42.0.3:443"}')
            with self.assertRaisesRegex(RuntimeError, "address changed"):
                host.verify_private_peer(runtime)
            connect.assert_not_called()

    def test_guest_and_shim_must_match_the_same_review(self):
        with tempfile.TemporaryDirectory() as name:
            folder = Path(name)
            source = folder / "pid-runtime"
            source.mkdir()
            candidate = folder / "candidate"
            candidate.mkdir()
            pins = {}
            for filename in ("containerd-shim-kata-v2", "kata-containers.img"):
                path = source / filename
                path.write_text(filename)
                pins[filename] = prepare_runtime.sha(path)
            with patch.object(prepare_runtime, "PID_RUNTIME", pins):
                image = source / "kata-containers.img"
                image.write_text("wrong guest")
                with self.assertRaisesRegex(ValueError, "kata-containers.img"):
                    prepare_runtime.copy_pid_runtime(source, candidate)
                image.unlink()
                other = folder / "other"
                other.write_text(image.name)
                image.symlink_to(other)
                with self.assertRaisesRegex(ValueError, "kata-containers.img"):
                    prepare_runtime.copy_pid_runtime(source, candidate)
                image.unlink()
                image.write_text(image.name)
                prepare_runtime.copy_pid_runtime(source, candidate)
                for filename, pin in pins.items():
                    self.assertEqual(prepare_runtime.sha(candidate / filename), pin)

    def test_scratch_requires_all_bytes_and_a_quota_denial(self):
        bridge = runpy.run_path(str(Path(__file__).with_name("build-link.py")))
        check = bridge["check_scratch_limit"]
        with patch("os.posix_fallocate") as allocate:
            allocate.side_effect = [None, OSError(errno.EDQUOT, "quota")]
            check(5, 2_000_000_000, 2_000_003_072, 4096)
            self.assertEqual(allocate.call_args_list[0].args, (5, 0, 2_000_000_000))
            self.assertEqual(allocate.call_args_list[1].args, (5, 2_000_003_072, 4096))
            allocate.side_effect = [None, OSError(errno.ENOSPC, "volume full")]
            with self.assertRaises(OSError):
                check(5, 4096, 4096, 4096)
            allocate.side_effect = [OSError(errno.EDQUOT, "insufficient")]
            with self.assertRaises(OSError):
                check(5, 4096, 4096, 4096)
            allocate.side_effect = [None, None]
            with self.assertRaises(ValueError):
                check(5, 4096, 4096, 4096)

    def test_pinned_archive_only_extracts_named_regular_files(self):
        with tempfile.TemporaryDirectory() as name:
            folder = Path(name)
            archive = folder / "payload.tar"
            with tarfile.open(archive, "w") as tar:
                for path in ("unexpected", "bin/test"):
                    entry = tarfile.TarInfo(path)
                    entry.size = 2
                    tar.addfile(entry, io.BytesIO(b"ok"))
                link = tarfile.TarInfo("bin/link")
                link.type = tarfile.SYMTYPE
                link.linkname = "../../other"
                tar.addfile(link)
            with self.assertRaisesRegex(ValueError, "Unverified cache"):
                prepare_runtime.download(folder, archive.name, "", "0" * 64)
            prepare_runtime.copy_members(archive, {"bin/test": "tool"}, folder)
            self.assertEqual((folder / "tool").read_bytes(), b"ok")
            self.assertFalse((folder / "unexpected").exists())
            with self.assertRaisesRegex(ValueError, "Invalid archive member"):
                prepare_runtime.copy_members(archive, {"bin/link": "other"}, folder)

    def test_guest_configuration_refuses_missing_limits(self):
        with tempfile.TemporaryDirectory() as name:
            folder = Path(name)
            config = folder / "configuration.toml"
            config.write_text("overhead_memory = 32\n")
            with self.assertRaisesRegex(ValueError, "Unexpected Kata"):
                prepare_runtime.configure(folder)
            config.write_text('enable_annotations = ["kernel_params"]\n'
                              'overhead_memory = 32\noverhead_vcpus = 0.2\n')
            with self.assertRaisesRegex(ValueError, "virtio_fs_extra_args"):
                prepare_runtime.configure(folder)
            config.write_text(config.read_text() + "virtio_fs_extra_args = []\n")
            with self.assertRaisesRegex(ValueError, "image"):
                prepare_runtime.configure(folder)
            config.write_text(config.read_text() + 'image = "/stock.img"\n')
            with patch.object(prepare_runtime.subprocess, "run") as run:
                prepare_runtime.configure(folder)
                self.assertEqual(run.call_count, 2)
            kata = tomllib.loads(config.read_text())
            self.assertEqual(kata["image"], host.BUNDLE["kata-containers.img"])
            self.assertEqual(kata["enable_annotations"], [])
            self.assertEqual(kata["overhead_memory"], 256)
            self.assertEqual(kata["overhead_vcpus"], 0.25)
            self.assertEqual(kata["virtio_fs_extra_args"], [
                "--rlimit-nofile=0", "--thread-pool-size=1", "-o", "announce_submounts",
            ])
            execution = tomllib.loads((folder / "execution-containerd.toml").read_text())
            self.assertEqual(execution["imports"], [])
            self.assertNotIn("grpc", execution)
            self.assertNotIn("root", execution)


class WorkloadTunnelTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.review = root / "runtime"
        self.review.mkdir()
        self.unit = root / "nmt-workload-tunnel.service"
        self.unit.write_text("reviewed service")
        self.unit.chmod(0o644)
        (self.review / self.unit.name).write_bytes(self.unit.read_bytes())
        self.token = root / "workload-tunnel.token"
        self.token.write_text("test")
        self.token.chmod(0o600)
        (root / "tools").mkdir()
        binary = root / "tools/cloudflared"
        binary.write_text("reviewed binary")
        binary.chmod(0o755)
        self.binary = binary
        self.status = {
            "ActiveState": "active", "SubState": "running", "UnitFileState": "enabled",
            "DropInPaths": "", "NeedDaemonReload": "no", "MainPID": "42",
            "FragmentPath": str(self.unit),
        }
        self.connections = 4
        patches = patch.multiple(host, ROOT=root, UNITS=root, CONFIG=root,
                                 CLOUDFLARED_SHA=host.sha(binary), run=self.command)
        patches.start()
        self.addCleanup(patches.stop)

    def command(self, *args, **kwargs):
        if args[:2] == ("systemctl", "show"):
            self.assertIn(self.unit.name, args)
            return "\n".join(key + "=" + value for key, value in self.status.items())
        self.assertEqual(args[0], "curl")
        self.assertEqual(args[-1], "http://127.0.0.1:21982/ready")
        return json.dumps({"status": 200, "readyConnections": self.connections})

    def verify(self):
        # Test runs are unprivileged. Only the fixture owner's ID is trusted.
        with patch.object(host, "ROOT_UID", self.unit.stat().st_uid), \
                patch.object(Path, "samefile", return_value=True):
            host.verify_workload_tunnel(self.review)

    def test_reuse_the_existing_connector_without_restarting_it(self):
        self.assertIn(self.unit.name, host.RUNTIME_FILES)
        self.assertNotIn("transport", host.SERVICES)
        self.verify()
        self.connections = 0
        with self.assertRaisesRegex(RuntimeError, "connections"):
            self.verify()

    def test_reject_changed_service_or_binary(self):
        self.status["DropInPaths"] = "override.conf"
        with self.assertRaisesRegex(RuntimeError, "service"):
            self.verify()
        self.status["DropInPaths"] = ""
        self.binary.write_text("changed")
        with self.assertRaisesRegex(RuntimeError, "binary"):
            self.verify()
        self.binary.write_text("reviewed binary")
        self.unit.write_text("changed")
        with self.assertRaisesRegex(RuntimeError, "unit"):
            self.verify()

    def test_refuse_readable_token_and_stale_process(self):
        self.token.chmod(0o644)
        with self.assertRaisesRegex(RuntimeError, "token"):
            self.verify()
        self.token.chmod(0o600)
        self.status["MainPID"] = "0"
        with self.assertRaisesRegex(RuntimeError, "service"):
            self.verify()


class ProductionHostTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.units = self.root / "units"
        self.units.mkdir()
        self.runtime = self.root / "runtime"
        self.current = self.root / "current"
        self.events = []
        patches = patch.multiple(host, ROOT=self.root, UNITS=self.units, CURRENT=self.current,
                                 LINKS={"runtime": str(self.runtime)},
                                 SERVICES={"manager": "/opt/nmt/current/node-manager production"},
                                 run=self.command, healthy=self.healthy)
        patches.start()
        self.addCleanup(patches.stop)
        self.old = self.candidate("old")
        self.new = self.candidate("new")

    def command(self, *args, **kwargs):
        self.events.append(args)
        return ""

    def healthy(self, candidate):
        self.events.append(("healthy", candidate.name))

    def candidate(self, name):
        folder = self.root / "releases" / name
        folder.mkdir(parents=True)
        for file in ["node", "worker.cjs", "runtime", host.unit_name("manager")]:
            (folder / file).write_text(name)
        return folder

    def deploy(self, candidate):
        with patch.object(host, "handshake"):
            host.activate(candidate)

    def test_host_runtime_requires_the_exact_reviewed_manifest_and_files(self):
        pins = {name: hashlib.sha256(name.encode()).hexdigest()
                for name in host.RUNTIME_FILES}
        contents = json.dumps(pins).encode()
        digest = hashlib.sha256(contents).hexdigest()
        bundle = self.runtime / digest
        bundle.mkdir(parents=True)
        with self.assertRaisesRegex(RuntimeError, "approved runtime manifest"):
            host.reviewed_runtime(digest)
        manifest = bundle / "manifest.json"
        manifest.write_bytes(contents + b" ")
        with self.assertRaisesRegex(RuntimeError, "Unreviewed runtime"):
            host.reviewed_runtime(digest)
        manifest.write_bytes(contents)
        for name in pins:
            (bundle / name).write_bytes(name.encode())
        self.assertEqual(host.reviewed_runtime(digest), (bundle, pins))
        (bundle / "node").write_bytes(b"different")
        with self.assertRaisesRegex(RuntimeError, "Invalid runtime artifact node"):
            host.reviewed_runtime(digest)

    def test_installed_release_requires_a_separate_host_pin(self):
        request = {"mode": "release", "version": "a" * 32, "uuid": "b" * 36,
                   "files": {}, "hostRuntime": "1" * 64, "source": "/tmp/unapproved"}
        with patch.object(host, "CONFIG", self.root):
            (self.root / "runtime.digest").write_text("2" * 64)
            with self.assertRaisesRegex(RuntimeError, "Review and pin"):
                host.validate_runner_request(request, 1000)
            (self.root / "runtime.digest").write_text(request["hostRuntime"])
            with self.assertRaisesRegex(RuntimeError, "Invalid upload directory"):
                host.validate_runner_request(request, 1000)
            with self.assertRaisesRegex(RuntimeError, "Invalid release operation"):
                host.validate_runner_request(dict(request, mode="prepare"), 1000)

    def test_rollback_restores_previous_runtime_worker_and_service(self):
        self.deploy(self.old)
        with patch.object(host, "handshake", side_effect=RuntimeError("promotion failed")):
            with self.assertRaisesRegex(RuntimeError, "promotion failed"):
                host.activate(self.new)
        self.assertEqual(self.current.resolve(), self.old)
        self.assertEqual(self.runtime.read_text(), "old")
        self.assertEqual((self.root / "recovery/worker.cjs").read_text(), "old")
        self.assertEqual((self.units / host.unit_name("manager")).read_text(), "old")
        self.assertIn(("healthy", "old"), self.events)

    def test_same_version_only_checks_health(self):
        self.deploy(self.old)
        self.events.clear()
        self.deploy(self.old)
        self.assertEqual(self.events, [("healthy", "old")])

    def test_unmanaged_unit_stops_switch(self):
        unit = self.units / host.unit_name("manager")
        unit.write_text("unmanaged")
        with self.assertRaisesRegex(RuntimeError, "Unmanaged"):
            self.deploy(self.new)
        self.assertEqual(unit.read_text(), "unmanaged")
        self.assertFalse(self.current.exists())
        self.assertFalse(self.runtime.exists())

    def test_invalid_volume_is_refused(self):
        for result in ["wrong ext4 rw,nodev,nosuid,prjquota", "a ext4 rw"]:
            with patch.object(host, "run", return_value=result):
                with self.assertRaisesRegex(RuntimeError, "Wrong capacity"):
                    host.check_volume("a" * 36)


if __name__ == "__main__":
    unittest.main()
