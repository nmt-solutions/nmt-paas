"""Real Resend feasibility with one parent key and disposable owned fixtures."""

import argparse
import datetime
import hashlib
import http.server
import json
import pathlib
import re
import socket
import subprocess
import threading
import time
import uuid

import requests
from resend_webhook_receiver import (
    OwnedWebhookState,
    make_server,
    official_vector_check,
)


class ProviderClient:
    def __init__(self, key):
        self.key = key
        self.lock = threading.Lock()
        self.last_request = 0

    def request(self, method, path, key=None, **options):
        assert path.startswith("/") and not path.startswith("//")
        with self.lock:
            remaining = 0.7 - (time.monotonic() - self.last_request)
            if remaining > 0:
                time.sleep(remaining)
            self.last_request = time.monotonic()
            headers = {"Authorization": "Bearer " + (key or self.key)}
            headers.update(options.pop("headers", {}))
            return requests.request(
                method,
                "https://api.resend.com" + path,
                headers=headers,
                timeout=(10, 25),
                allow_redirects=False,
                **options,
            )


def start_timeout_forwarder(client, key, payload, idempotency_key):
    outcome = {}
    completed = threading.Event()

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *arguments):
            pass

        def do_POST(self):
            try:
                response = client.request(
                    "POST",
                    "/emails",
                    key=key,
                    json=payload,
                    headers={"Idempotency-Key": idempotency_key},
                )
                outcome["status"] = response.status_code
                outcome["id"] = response.json().get("id")
                completed.set()
                # The provider really accepts the request, but the client has
                # already lost its response. Retrying must retain the same key.
                time.sleep(1)
                self.send_response(response.status_code)
                self.end_headers()
                self.wfile.write(b"response deliberately delayed")
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            except (requests.RequestException, OSError, ValueError, KeyError) as error:
                outcome["errorClass"] = type(error).__name__
                completed.set()

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread, completed, outcome


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--private-directory", type=pathlib.Path, required=True)
    parser.add_argument("--event-wait-seconds", type=int, default=180)
    arguments = parser.parse_args()
    assert 30 <= arguments.event_wait_seconds <= 300
    private = arguments.private_directory
    registry_path = private / "provider-secret-refs.json"
    references = json.loads(registry_path.read_text(encoding="utf-8"))
    settings = json.loads(
        (private / "provider-settings.json").read_text(encoding="utf-8")
    )
    parent_key = (
        pathlib.Path(references["resend-api-key"]["file"])
        .read_text(encoding="utf-8")
        .strip()
    )
    client = ProviderClient(parent_key)
    run_id = uuid.uuid4().hex
    run_directory = private / ("resend-poc-" + run_id)
    run_directory.mkdir()
    subject_prefix = "nmt-poc-" + run_id
    key_name = "nmt-poc-" + run_id
    state = OwnedWebhookState("/hooks/" + run_id, subject_prefix, run_directory)
    evidence = (
        pathlib.Path(__file__).resolve().parents[3]
        / "docs/poc/evidence/2026-11-16-actual-host"
    )
    report_path = evidence / "resend-provider.json"
    if report_path.exists():
        old = json.loads(report_path.read_text(encoding="utf-8"))
        (evidence / ("resend-provider-attempt-" + old["runId"] + ".json")).write_text(
            json.dumps(old, indent=2) + "\n", encoding="utf-8"
        )
    report = {
        "checkedAt": datetime.datetime.now(datetime.UTC).isoformat(),
        "runId": run_id,
        "status": "BLOCKED",
        "scope": "Synthetic approved-recipient compatibility mail and provider test bounce; real signed events and idempotency",
        "sharedManagementKeyPreserved": True,
        "cases": {},
        "qualification": "Standalone POC; production durable outbox and UI holds remain later acceptance. A delivered event proves receiving-server acceptance, not inbox placement or reading.",
    }
    server = None
    server_thread = None
    tunnel = None
    tunnel_log = None
    webhook_id = None
    temporary_key_id = None
    sending_key = None
    endpoint = None
    key_absence_verified = False
    webhook_absence_verified = False
    email_payload = None
    email_idempotency_key = "nmt-poc-compatibility/" + run_id

    def save():
        report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    def record(label, response, **extra):
        entry = {"httpStatus": response.status_code, **extra}
        if response.status_code >= 400:
            try:
                entry["errorName"] = response.json().get("name")
            except ValueError:
                entry["errorName"] = "non_json_error"
        report["cases"][label] = entry
        report["lastCase"] = label
        save()
        return response

    def save_secret(label, value):
        destination = run_directory / (label + ".txt")
        destination.write_text(value, encoding="utf-8")
        current = json.loads(registry_path.read_text(encoding="utf-8"))
        current["resend-poc-" + run_id + "-" + label] = {"file": str(destination)}
        registry_path.write_text(json.dumps(current, indent=2) + "\n", encoding="utf-8")

    def list_owned(path, field, value):
        response = client.request("GET", path)
        assert response.status_code == 200, "Cannot reconcile owned provider fixtures"
        body = response.json()
        assert not body.get("has_more", False), (
            "Fixture reconciliation needs pagination"
        )
        return [item for item in body["data"] if item.get(field) == value]

    def delete_fixture(path, label):
        response = record(label, client.request("DELETE", path))
        return response.status_code in [200, 204, 404]

    try:
        report["signatureVectors"] = official_vector_check()
        save()
        domains = record("parentDomainRead", client.request("GET", "/domains"))
        if domains.status_code != 200:
            report["blocker"] = "Existing key lacks usable domain-management access"
            return
        domain_name = settings["resendFrom"].rsplit("@", 1)[1]
        domain = next(
            (item for item in domains.json()["data"] if item["name"] == domain_name),
            None,
        )
        if domain is None or domain["status"] != "verified":
            report["blocker"] = "The supplied From domain is not verified for sending"
            return
        domain_id = str(uuid.UUID(domain["id"]))
        report["sendingDomain"] = {
            "name": domain_name,
            "id": domain_id,
            "verified": True,
        }
        changed_key = parent_key[:-1] + ("a" if parent_key[-1] != "a" else "b")
        invalid = record(
            "invalidParentDenied",
            client.request("GET", "/domains", key=changed_key),
        )
        assert invalid.status_code in [400, 401, 403]
        assert not list_owned("/api-keys", "name", key_name)
        key_absence_verified = True

        tool = json.loads(
            (private / "resend-tunnel-client.json").read_text(encoding="utf-8")
        )
        binary = pathlib.Path(tool["file"])
        assert hashlib.sha256(binary.read_bytes()).hexdigest() == tool["sha256"]
        server = make_server(state)
        server_thread = threading.Thread(target=server.serve_forever, daemon=True)
        server_thread.start()
        tunnel_log = (run_directory / "tunnel.log").open("w", encoding="utf-8")
        tunnel = subprocess.Popen(
            [
                str(binary),
                "tunnel",
                "--no-autoupdate",
                "--protocol",
                "http2",
                "--url",
                "http://127.0.0.1:" + str(server.server_port),
            ],
            cwd=run_directory,
            stdout=tunnel_log,
            stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            assert tunnel.poll() is None, "Temporary tunnel exited before readiness"
            tunnel_log.flush()
            text = (run_directory / "tunnel.log").read_text(
                encoding="utf-8", errors="replace"
            )
            match = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", text)
            if match:
                endpoint = match.group() + state.path
                try:
                    health = requests.get(endpoint + "/health", timeout=(5, 5))
                    if health.status_code == 200 and health.text == "nmt-resend-poc":
                        break
                except requests.RequestException:
                    pass
            time.sleep(1)
        else:
            raise AssertionError("Temporary callback did not become reachable")
        (run_directory / "endpoint.json").write_text(
            json.dumps({"endpoint": endpoint}), encoding="utf-8"
        )
        report["cases"]["temporaryHttpsCallback"] = {
            "status": "PASS",
            "accountCredentialRequired": False,
        }
        assert not list_owned("/webhooks", "endpoint", endpoint)
        webhook_absence_verified = True
        created = record(
            "createOwnedWebhook",
            client.request(
                "POST",
                "/webhooks",
                json={
                    "endpoint": endpoint,
                    "events": [
                        "email.sent",
                        "email.delivered",
                        "email.bounced",
                        "email.failed",
                    ],
                },
            ),
        )
        assert created.status_code in [200, 201]
        webhook_id = str(uuid.UUID(created.json()["id"]))
        state.secret = created.json()["signing_secret"]
        save_secret("webhook-signing-secret", state.secret)
        report["webhookId"] = webhook_id
        created = record(
            "createOwnedSendingKey",
            client.request(
                "POST",
                "/api-keys",
                json={
                    "name": key_name,
                    "permission": "sending_access",
                    "domain_id": domain_id,
                },
            ),
        )
        assert created.status_code in [200, 201]
        temporary_key_id = str(uuid.UUID(created.json()["id"]))
        sending_key = created.json()["token"]
        save_secret("temporary-sending-key", sending_key)
        report["temporaryKeyId"] = temporary_key_id
        scoped = record(
            "scopedKeyManagementDenied",
            client.request("GET", "/domains", key=sending_key),
        )
        assert scoped.status_code in [401, 403]
        email_payload = {
            "from": settings["resendFrom"],
            "to": [settings["resendTestRecipient"]],
            "subject": subject_prefix + " synthetic compatibility review",
            "text": "NMT PaaS POC only. Synthetic release v2 pauses future v1 task attempts for compatibility review. No real task or release was changed.",
            "tags": [{"name": "nmt_poc", "value": run_id}],
        }
        forwarder, forwarder_thread, completed, outcome = start_timeout_forwarder(
            client,
            sending_key,
            email_payload,
            email_idempotency_key,
        )
        timed_out = False
        try:
            try:
                requests.post(
                    "http://127.0.0.1:" + str(forwarder.server_port), timeout=(2, 0.1)
                )
            except requests.ReadTimeout:
                timed_out = True
            assert completed.wait(35), "Provider acceptance could not be reconciled"
            assert (
                timed_out and outcome.get("status") in [200, 201] and outcome.get("id")
            )
        finally:
            forwarder.shutdown()
            forwarder.server_close()
            forwarder_thread.join(timeout=5)
        email_id = str(uuid.UUID(outcome["id"]))
        report["compatibilityEmailId"] = email_id
        report["cases"]["realProviderLostResponse"] = {
            "clientReadTimedOut": True,
            "upstreamStatus": outcome["status"],
            "providerAccepted": True,
        }
        repeated = record(
            "idempotentRetry",
            client.request(
                "POST",
                "/emails",
                key=sending_key,
                json=email_payload,
                headers={"Idempotency-Key": email_idempotency_key},
            ),
        )
        assert repeated.status_code in [200, 201] and repeated.json()["id"] == email_id
        changed = record(
            "changedPayloadSameKeyDenied",
            client.request(
                "POST",
                "/emails",
                key=sending_key,
                json={**email_payload, "text": "changed synthetic content"},
                headers={"Idempotency-Key": email_idempotency_key},
            ),
        )
        assert (
            changed.status_code == 409
            and changed.json()["name"] == "invalid_idempotent_request"
        )
        bounced = record(
            "sendProviderTestBounce",
            client.request(
                "POST",
                "/emails",
                key=sending_key,
                json={
                    **email_payload,
                    "to": ["bounced+" + run_id + "@resend.dev"],
                    "subject": subject_prefix + " provider bounce fixture",
                },
                headers={"Idempotency-Key": "nmt-poc-bounce/" + run_id},
            ),
        )
        assert bounced.status_code in [200, 201]
        bounce_id = str(uuid.UUID(bounced.json()["id"]))
        report["bounceEmailId"] = bounce_id
        deadline = time.monotonic() + arguments.event_wait_seconds
        while time.monotonic() < deadline:
            events = state.snapshot()
            delivered = any(
                event["emailId"] == email_id and event["type"] == "email.delivered"
                for event in events
            )
            bounce_seen = any(
                event["emailId"] == bounce_id and event["type"] == "email.bounced"
                for event in events
            )
            if delivered and bounce_seen:
                break
            time.sleep(1)
        else:
            raise AssertionError(
                "Required real signed delivery/bounce events not observed within the bounded window"
            )
        for label, identifier, expected in [
            ("retrieveDeliveredEmail", email_id, "delivered"),
            ("retrieveBouncedEmail", bounce_id, "bounced"),
        ]:
            retrieved = record(label, client.request("GET", "/emails/" + identifier))
            assert (
                retrieved.status_code == 200
                and retrieved.json()["last_event"] == expected
            )
        body, headers = state.samples[0]
        local_url = "http://127.0.0.1:" + str(server.server_port) + state.path
        before = len(state.snapshot())
        replay = requests.post(local_url, data=body, headers=headers, timeout=10)
        assert replay.status_code == 200 and len(state.snapshot()) == before
        invalid_cases = [
            ("rawBodyTamperDenied", body + b" ", headers),
            ("wrongSignatureDenied", body, {**headers, "svix-signature": "v1,invalid"}),
            ("missingSignatureDenied", body, {}),
            (
                "staleTimestampDenied",
                body,
                {**headers, "svix-timestamp": str(int(time.time()) - 1000)},
            ),
        ]
        for label, changed_body, changed_headers in invalid_cases:
            response = requests.post(
                local_url, data=changed_body, headers=changed_headers, timeout=10
            )
            assert response.status_code == 401
            report["cases"][label] = {"httpStatus": response.status_code}
        report["cases"]["signedDuplicateDeduplicated"] = {
            "httpStatus": replay.status_code,
            "processedEventCountUnchanged": True,
        }
        report["signedEvents"] = state.snapshot()
        report["allRequiredChecksPassed"] = True
        save()
    except (
        requests.RequestException,
        OSError,
        ValueError,
        KeyError,
        AssertionError,
    ) as error:
        report["errorClass"] = type(error).__name__
        report["blocker"] = (
            str(error) or "Expectation failed after " + report.get("lastCase", "setup")
            if isinstance(error, AssertionError)
            else "Provider/network step did not complete; private diagnostics retained"
        )
    finally:
        cleanup = {}
        try:
            if webhook_id is None and endpoint and webhook_absence_verified:
                matches = list_owned("/webhooks", "endpoint", endpoint)
                assert len(matches) <= 1
                webhook_id = matches[0]["id"] if matches else None
            if webhook_id:
                cleanup["ownedWebhookRemoved"] = delete_fixture(
                    "/webhooks/" + webhook_id, "deleteOwnedWebhook"
                )
                check = record(
                    "ownedWebhookAbsent",
                    client.request("GET", "/webhooks/" + webhook_id),
                )
                cleanup["ownedWebhookAbsent"] = check.status_code == 404
        except (
            requests.RequestException,
            OSError,
            ValueError,
            KeyError,
            AssertionError,
        ) as error:
            cleanup["ownedWebhookCleanupVerified"] = False
            report["webhookCleanupErrorClass"] = type(error).__name__
        try:
            if temporary_key_id is None and key_absence_verified:
                matches = list_owned("/api-keys", "name", key_name)
                assert len(matches) <= 1
                temporary_key_id = matches[0]["id"] if matches else None
            if temporary_key_id:
                cleanup["ownedSendingKeyRemoved"] = delete_fixture(
                    "/api-keys/" + temporary_key_id, "deleteOwnedSendingKey"
                )
                if sending_key and email_payload:
                    revoked = record(
                        "ownedKeyRevocationDenied",
                        client.request(
                            "POST",
                            "/emails",
                            key=sending_key,
                            json=email_payload,
                            headers={"Idempotency-Key": email_idempotency_key},
                        ),
                    )
                    cleanup["ownedKeyRevocationProved"] = revoked.status_code in [
                        400,
                        401,
                        403,
                    ]
        except (
            requests.RequestException,
            OSError,
            ValueError,
            KeyError,
            AssertionError,
        ) as error:
            cleanup["ownedSendingKeyCleanupVerified"] = False
            report["keyCleanupErrorClass"] = type(error).__name__
        try:
            parent = record(
                "sharedParentStillUsable", client.request("GET", "/domains")
            )
            cleanup["sharedParentPreserved"] = parent.status_code == 200
        except (
            requests.RequestException,
            OSError,
            ValueError,
            KeyError,
            AssertionError,
        ) as error:
            cleanup["providerCleanupVerified"] = False
            report["cleanupErrorClass"] = type(error).__name__
        if tunnel:
            tunnel.terminate()
            try:
                tunnel.wait(timeout=10)
            except subprocess.TimeoutExpired:
                tunnel.kill()
                tunnel.wait(timeout=10)
            cleanup["temporaryTunnelStopped"] = tunnel.poll() is not None
        if tunnel_log:
            tunnel_log.close()
        if server:
            port = server.server_port
            server.shutdown()
            server.server_close()
            server_thread.join(timeout=5)
            with socket.socket() as probe:
                probe.settimeout(1)
                cleanup["localReceiverClosed"] = (
                    probe.connect_ex(("127.0.0.1", port)) != 0
                )
        report["cleanup"] = cleanup
        report["signedEvents"] = state.snapshot()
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
                    "provider": "Resend",
                    "status": report["status"],
                    "casesRecorded": len(report["cases"]),
                    "signedEvents": len(report["signedEvents"]),
                    "cleanup": cleanup,
                }
            )
        )
        raise SystemExit(0 if report["status"] == "PASS" else 1)


if __name__ == "__main__":
    main()
