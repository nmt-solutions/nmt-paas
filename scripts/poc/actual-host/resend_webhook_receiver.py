"""Bounded raw-body Svix verification and an owned-message-only POC receiver."""

import base64
import hashlib
import hmac
import http.server
import json
import threading
import time


class InvalidWebhook(Exception):
    pass


def verify_payload(secret, body, headers, now=None):
    identifier = headers.get("svix-id", "")
    timestamp = headers.get("svix-timestamp", "")
    signatures = headers.get("svix-signature", "")
    if (
        not 0 < len(identifier) <= 256
        or not 0 < len(timestamp) <= 12
        or not timestamp.isdigit()
        or not 0 < len(signatures) <= 4096
    ):
        raise InvalidWebhook("Missing or invalid signature headers")
    current = time.time() if now is None else now
    if abs(current - int(timestamp)) > 300:
        raise InvalidWebhook("Timestamp outside tolerance")
    encoded = secret.removeprefix("whsec_")
    try:
        key = base64.b64decode(encoded + "=" * (-len(encoded) % 4), validate=True)
    except ValueError as error:
        raise InvalidWebhook("Invalid signing-secret encoding") from error
    content = (identifier + "." + timestamp + ".").encode() + body
    expected = base64.b64encode(hmac.digest(key, content, hashlib.sha256)).decode()
    valid = any(
        signature.startswith("v1,") and hmac.compare_digest(signature[3:], expected)
        for signature in signatures.split()
    )
    if not valid:
        raise InvalidWebhook("Signature mismatch")


class OwnedWebhookState:
    def __init__(self, path, subject_prefix, private_directory):
        self.path = path
        self.subject_prefix = subject_prefix
        self.private_directory = private_directory
        self.secret = None
        self.events = {}
        self.samples = []
        self.duplicate_count = 0
        self.rejected_count = 0
        self.foreign_ignored_count = 0
        self.lock = threading.Lock()

    def accept(self, body, headers):
        try:
            if self.secret is None:
                raise InvalidWebhook("Signing secret is not ready")
            verify_payload(self.secret, body, headers)
        except InvalidWebhook:
            with self.lock:
                self.rejected_count += 1
            return 401
        try:
            event = json.loads(body)
        except ValueError:
            return 400
        if not isinstance(event, dict) or not isinstance(event.get("data"), dict):
            return 400
        subject = event["data"].get("subject")
        if not isinstance(subject, str) or not subject.startswith(self.subject_prefix):
            # The provider endpoint is account-wide. Never retain other mail.
            with self.lock:
                self.foreign_ignored_count += 1
            return 200
        if not isinstance(event.get("type"), str) or not isinstance(
            event["data"].get("email_id"), str
        ):
            return 400
        identifier = headers["svix-id"]
        with self.lock:
            if identifier in self.events:
                self.duplicate_count += 1
                return 200
            summary = {
                "eventId": identifier,
                "type": event["type"],
                "emailId": event["data"]["email_id"],
                "signatureVerified": True,
            }
            self.events[identifier] = summary
            self.samples.append((body, dict(headers)))
            archive = {
                "rawBodyBase64": base64.b64encode(body).decode(),
                "headers": dict(headers),
            }
            destination = self.private_directory / (
                "event-" + str(len(self.events)) + ".json"
            )
            destination.write_text(
                json.dumps(archive, indent=2) + "\n", encoding="utf-8"
            )
        return 200

    def snapshot(self):
        with self.lock:
            return list(self.events.values())


def make_server(state):
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *arguments):
            pass

        def do_GET(self):
            status = 200 if self.path == state.path + "/health" else 404
            self.send_response(status)
            self.end_headers()
            self.wfile.write(b"nmt-resend-poc" if status == 200 else b"not found")

        def do_POST(self):
            if self.path != state.path:
                self.send_error(404)
                return
            length = self.headers.get("Content-Length", "")
            if not length.isdigit() or not 0 < int(length) <= 65536:
                self.send_error(413)
                return
            self.connection.settimeout(10)
            body = self.rfile.read(int(length))
            if len(body) != int(length):
                self.send_error(400)
                return
            headers = {
                name: self.headers.get(name, "")
                for name in ["svix-id", "svix-timestamp", "svix-signature"]
            }
            status = state.accept(body, headers)
            self.send_response(status)
            self.end_headers()
            self.wfile.write(b"accepted" if status == 200 else b"invalid")

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    return server


def official_vector_check():
    # Published Svix example; the clock is controlled only for this old vector.
    secret = "whsec_plJ3nmyCDGBKInavdOK15jsl"
    body = b'{"event_type":"ping","data":{"success":true}}'
    headers = {
        "svix-id": "msg_loFOjxBNrRLzqYUf",
        "svix-timestamp": "1731705121",
        "svix-signature": "v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=",
    }
    verify_payload(secret, body, headers, now=1731705121)
    failures = 0
    for changed_body, changed_headers, current in [
        (body + b" ", headers, 1731705121),
        (body, {**headers, "svix-signature": "v1,invalid"}, 1731705121),
        (body, headers, 1731705522),
    ]:
        try:
            verify_payload(secret, changed_body, changed_headers, now=current)
        except InvalidWebhook:
            failures += 1
    assert failures == 3
    return {"officialVectorPassed": True, "negativeVectorsRejected": failures}


if __name__ == "__main__":
    print(json.dumps(official_vector_check()))
