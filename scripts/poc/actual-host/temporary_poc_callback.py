"""Own one ephemeral tunnel process; reuse the already verified client binary."""

import hashlib
import json
import pathlib
import re
import subprocess
import time

import requests


class TemporaryCallback:
    def __init__(self, private, directory, port, path, health_body):
        tool = json.loads(
            (private / "resend-tunnel-client.json").read_text(encoding="utf-8")
        )
        self.binary = pathlib.Path(tool["file"])
        assert hashlib.sha256(self.binary.read_bytes()).hexdigest() == tool["sha256"]
        self.directory = directory
        self.port = port
        self.path = path
        self.health_body = health_body
        self.process = None
        self.log = None

    def __enter__(self):
        self.log = (self.directory / "tunnel.log").open("w", encoding="utf-8")
        try:
            self.process = subprocess.Popen(
                [
                    str(self.binary),
                    "tunnel",
                    "--no-autoupdate",
                    "--protocol",
                    "http2",
                    "--url",
                    "http://127.0.0.1:" + str(self.port),
                ],
                cwd=self.directory,
                stdout=self.log,
                stderr=subprocess.STDOUT,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            deadline = time.monotonic() + 90
            while time.monotonic() < deadline:
                assert self.process.poll() is None, "Temporary callback process exited"
                self.log.flush()
                text = (self.directory / "tunnel.log").read_text(
                    encoding="utf-8", errors="replace"
                )
                match = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", text)
                if match:
                    endpoint = match.group() + self.path
                    try:
                        response = requests.get(endpoint + "/health", timeout=(5, 5))
                        if (
                            response.status_code == 200
                            and response.text == self.health_body
                        ):
                            (self.directory / "endpoint.json").write_text(
                                json.dumps({"endpoint": endpoint}), encoding="utf-8"
                            )
                            return endpoint
                    except requests.RequestException:
                        pass
                time.sleep(1)
            raise AssertionError("Temporary HTTPS callback readiness timed out")
        except (requests.RequestException, OSError, AssertionError):
            self.stop()
            raise

    def stop(self):
        if self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=10)
        if self.log:
            self.log.close()

    def __exit__(self, exception_type, exception, traceback):
        self.stop()

    @property
    def stopped(self):
        return self.process is None or self.process.poll() is not None
