"""Real signed GitHub push test/redelivery using the existing shared PAT."""

import argparse
import datetime
import hashlib
import hmac
import http.server
import json
import pathlib
import secrets
import socket
import threading
import time
import uuid

import requests
from temporary_poc_callback import TemporaryCallback


def signature_matches(secret, body, supplied):
    expected = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return len(supplied) == len(expected) and hmac.compare_digest(supplied, expected)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--private-directory", type=pathlib.Path, required=True)
    arguments = parser.parse_args()
    private = arguments.private_directory
    references_path = private / "provider-secret-refs.json"
    references = json.loads(references_path.read_text(encoding="utf-8"))
    token = (
        pathlib.Path(references["github-management-pat"]["file"])
        .read_text(encoding="utf-8")
        .strip()
    )
    run_id = uuid.uuid4().hex
    directory = private / ("github-webhook-poc-" + run_id)
    directory.mkdir()
    secret = secrets.token_urlsafe(32)
    secret_path = directory / "webhook-secret.txt"
    secret_path.write_text(secret, encoding="utf-8")
    references["github-webhook-poc-" + run_id] = {"file": str(secret_path)}
    references_path.write_text(
        json.dumps(references, indent=2) + "\n", encoding="utf-8"
    )
    assert signature_matches(
        "It's a Secret to Everybody",
        b"Hello, World!",
        "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17",
    )
    headers = {
        "Authorization": "Bearer " + token,
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2026-03-10",
    }
    base = "https://api.github.com/repos/nmt-solutions/nmt-paas"
    evidence = (
        pathlib.Path(__file__).resolve().parents[3]
        / "docs/poc/evidence/2026-11-16-actual-host"
    )
    report_path = evidence / "github-webhook-provider.json"
    if report_path.exists():
        previous = json.loads(report_path.read_text(encoding="utf-8"))
        (
            evidence / ("github-webhook-attempt-" + previous["runId"] + ".json")
        ).write_text(json.dumps(previous, indent=2) + "\n", encoding="utf-8")
    report = {
        "checkedAt": datetime.datetime.now(datetime.UTC).isoformat(),
        "runId": run_id,
        "status": "BLOCKED",
        "cases": {},
        "appAuthenticationStatus": "UNTESTED",
        "qualification": "PAT-managed repository webhook; GitHub's push-test API uses an existing push. No commit, branch or deployment created; not GitHub App JWT/installation proof or production ingress/domain acceptance.",
    }
    events = {}
    samples = []
    body_hashes = set()
    state_lock = threading.Lock()
    duplicate_count = 0
    hook_id = None
    endpoint = None
    verified_absent = False
    callback = None
    callback_path = "/hooks/" + run_id

    def save():
        report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    def call(label, method, suffix, **options):
        response = requests.request(
            method,
            base + suffix,
            headers=headers,
            timeout=(10, 25),
            allow_redirects=False,
            **options,
        )
        report["lastCase"] = label
        report["cases"][label] = {"httpStatus": response.status_code}
        save()
        return response

    repository = call("repositoryRead", "GET", "")
    assert repository.status_code == 200
    repository_id = repository.json()["id"]
    report["repositoryId"] = repository_id

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *arguments):
            pass

        def do_GET(self):
            self.send_response(200 if self.path == callback_path + "/health" else 404)
            self.end_headers()
            self.wfile.write(b"nmt-github-poc")

        def do_POST(self):
            nonlocal duplicate_count
            if self.path != callback_path:
                self.send_error(404)
                return
            length = self.headers.get("Content-Length", "")
            if not length.isdigit() or not 0 < int(length) <= 1024**2:
                self.send_error(413)
                return
            self.connection.settimeout(10)
            body = self.rfile.read(int(length))
            signature = self.headers.get("X-Hub-Signature-256", "")
            if len(body) != int(length) or not signature_matches(
                secret, body, signature
            ):
                self.send_error(403)
                return
            try:
                payload = json.loads(body)
                valid_repository = (
                    payload.get("repository", {}).get("id") == repository_id
                )
                event = self.headers.get("X-GitHub-Event", "")
                delivery = str(uuid.UUID(self.headers.get("X-GitHub-Delivery", "")))
                if not valid_repository or event not in ["ping", "push"]:
                    self.send_error(403)
                    return
            except (ValueError, AttributeError):
                self.send_error(400)
                return
            digest = hashlib.sha256(body).hexdigest()
            with state_lock:
                if delivery in events or digest in body_hashes:
                    duplicate_count += 1
                else:
                    summary = {
                        "deliveryId": delivery,
                        "event": event,
                        "signatureVerified": True,
                        "payloadSha256": digest,
                    }
                    if event == "push":
                        summary.update(
                            {"ref": payload.get("ref"), "after": payload.get("after")}
                        )
                    events[delivery] = summary
                    body_hashes.add(digest)
                    selected_headers = {
                        name: self.headers.get(name, "")
                        for name in [
                            "X-GitHub-Event",
                            "X-GitHub-Delivery",
                            "X-Hub-Signature-256",
                        ]
                    }
                    samples.append((event, body, selected_headers))
                    (directory / ("payload-" + delivery + ".json")).write_bytes(body)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"accepted")

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()
    try:
        callback = TemporaryCallback(
            private, directory, server.server_port, callback_path, "nmt-github-poc"
        )
        with callback as endpoint:
            hooks = call(
                "verifyAbsentOwnedEndpoint", "GET", "/hooks", params={"per_page": 100}
            )
            assert hooks.status_code == 200 and len(hooks.json()) < 100
            assert not any(
                item["config"].get("url") == endpoint for item in hooks.json()
            )
            verified_absent = True
            created = call(
                "createOwnedHook",
                "POST",
                "/hooks",
                json={
                    "name": "web",
                    "active": True,
                    "events": ["push"],
                    "config": {
                        "url": endpoint,
                        "content_type": "json",
                        "secret": secret,
                        "insecure_ssl": "0",
                    },
                },
            )
            assert created.status_code == 201
            hook_id = int(created.json()["id"])
            report["hookId"] = hook_id
            triggered = call(
                "triggerRealProviderPushTest",
                "POST",
                "/hooks/" + str(hook_id) + "/tests",
            )
            assert triggered.status_code == 204
            deadline = time.monotonic() + 90
            while time.monotonic() < deadline:
                with state_lock:
                    ready = any(item["event"] == "push" for item in events.values())
                if ready:
                    break
                time.sleep(1)
            assert ready, "Real signed push-test delivery was not received"
            deliveries = call(
                "deliveryStatusRead",
                "GET",
                "/hooks/" + str(hook_id) + "/deliveries",
                params={"per_page": 100},
            )
            assert deliveries.status_code == 200
            push_delivery = next(
                item for item in deliveries.json() if item["event"] == "push"
            )
            report["providerDelivery"] = {
                name: push_delivery.get(name)
                for name in ["id", "guid", "status_code", "repository_id", "event"]
            }
            report["providerDelivery"]["id"] = str(push_delivery["id"])
            assert push_delivery["status_code"] == 200
            response = call(
                "providerRedeliveryRequested",
                "POST",
                "/hooks/"
                + str(hook_id)
                + "/deliveries/"
                + str(push_delivery["id"])
                + "/attempts",
            )
            assert response.status_code == 202
            deadline = time.monotonic() + 60
            while time.monotonic() < deadline:
                with state_lock:
                    replayed = duplicate_count > 0
                if replayed:
                    break
                time.sleep(1)
            assert replayed, (
                "Provider redelivery did not reach the deduplication boundary"
            )
            _event, body, signed_headers = next(
                item for item in samples if item[0] == "push"
            )
            local = "http://127.0.0.1:" + str(server.server_port) + callback_path
            for label, changed_body, changed_headers in [
                ("bodyTamperDenied", body + b" ", signed_headers),
                (
                    "wrongSignatureDenied",
                    body,
                    {**signed_headers, "X-Hub-Signature-256": "sha256=" + "0" * 64},
                ),
                ("missingSignatureDenied", body, {}),
            ]:
                response = requests.post(
                    local, data=changed_body, headers=changed_headers, timeout=10
                )
                assert response.status_code == 403
                report["cases"][label] = {"httpStatus": response.status_code}
            before = len(events)
            changed_delivery = {
                **signed_headers,
                "X-GitHub-Delivery": str(uuid.uuid4()),
            }
            response = requests.post(
                local, data=body, headers=changed_delivery, timeout=10
            )
            assert response.status_code == 200 and len(events) == before
            report["cases"]["changedDeliveryIdStillDeduplicated"] = {
                "httpStatus": 200,
                "payloadDigestDeduplication": True,
            }
            report["providerRedeliveryDeduplicated"] = True
            report["signedEvents"] = list(events.values())
            report["allRequiredChecksPassed"] = True
    except (
        requests.RequestException,
        OSError,
        ValueError,
        KeyError,
        StopIteration,
        AssertionError,
    ) as error:
        report["errorClass"] = type(error).__name__
        report["blocker"] = (
            (
                str(error)
                or "Expectation failed after " + report.get("lastCase", "setup")
            )
            if isinstance(error, AssertionError)
            else "Provider or callback step did not complete"
        )
    finally:
        cleanup = {}
        try:
            if hook_id is None and endpoint and verified_absent:
                hooks = call(
                    "reconcileUnknownHookCreate",
                    "GET",
                    "/hooks",
                    params={"per_page": 100},
                )
                assert hooks.status_code == 200 and len(hooks.json()) < 100
                owned = [
                    item
                    for item in hooks.json()
                    if item["config"].get("url") == endpoint
                ]
                assert len(owned) <= 1
                hook_id = owned[0]["id"] if owned else None
            if hook_id:
                owned = call(
                    "verifyOwnedHookBeforeDelete", "GET", "/hooks/" + str(hook_id)
                )
                assert (
                    owned.status_code == 200
                    and owned.json()["config"]["url"] == endpoint
                )
                removed = call("deleteOwnedHook", "DELETE", "/hooks/" + str(hook_id))
                absent = call("ownedHookAbsent", "GET", "/hooks/" + str(hook_id))
                cleanup["ownedHookDeleted"] = (
                    removed.status_code == 204 and absent.status_code == 404
                )
            retained = call("sharedPatStillUsable", "GET", "")
            cleanup["sharedPatPreserved"] = retained.status_code == 200
        except (
            requests.RequestException,
            OSError,
            ValueError,
            KeyError,
            AssertionError,
        ) as error:
            cleanup["providerCleanupVerified"] = False
            report["cleanupErrorClass"] = type(error).__name__
        if callback:
            callback.stop()
            cleanup["tunnelStopped"] = callback.stopped
        port = server.server_port
        server.shutdown()
        server.server_close()
        server_thread.join(timeout=5)
        with socket.socket() as probe:
            probe.settimeout(1)
            cleanup["receiverClosed"] = probe.connect_ex(("127.0.0.1", port)) != 0
        report["cleanup"] = cleanup
        report["status"] = (
            "PASS"
            if report.get("allRequiredChecksPassed") and all(cleanup.values())
            else "BLOCKED"
        )
        report["finishedAt"] = datetime.datetime.now(datetime.UTC).isoformat()
        save()
        print(
            json.dumps(
                {
                    "githubSignedPushPrimitive": report["status"],
                    "cases": len(report["cases"]),
                    "cleanup": cleanup,
                }
            )
        )
    return 0 if report["status"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
