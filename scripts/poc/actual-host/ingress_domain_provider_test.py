"""Real disposable DNS/TLS/tunnel proof with the existing Cloudflare key."""

import argparse
import datetime
import hashlib
import http.server
import json
import pathlib
import socket
import subprocess
import threading
import time
import uuid

import requests
from dns_poc_gate import require_dns_poc_enabled


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--private-directory", type=pathlib.Path, required=True)
    arguments = parser.parse_args()
    require_dns_poc_enabled()
    private = arguments.private_directory
    registry_path = private / "provider-secret-refs.json"
    references = json.loads(registry_path.read_text(encoding="utf-8"))
    settings = json.loads(
        (private / "provider-settings.json").read_text(encoding="utf-8")
    )
    token = (
        pathlib.Path(references["r2-settings-api-token"]["file"])
        .read_text(encoding="utf-8")
        .strip()
    )
    account = settings["r2AccountId"]
    domain = settings["resendFrom"].rsplit("@", 1)[1]
    run_id = uuid.uuid4().hex
    name = "nmt-poc-" + run_id
    hostname = name + "." + domain
    challenge_name = "_nmt-proof." + hostname
    challenge = "nmt-poc-ownership-" + uuid.uuid4().hex
    marker = "Owned NMT POC " + run_id
    directory = private / ("ingress-poc-" + run_id)
    directory.mkdir()
    evidence = (
        pathlib.Path(__file__).resolve().parents[3]
        / "docs/poc/evidence/2026-11-16-actual-host"
    )
    report_path = evidence / "ingress-domain-provider.json"
    if report_path.exists():
        previous = json.loads(report_path.read_text(encoding="utf-8"))
        (
            evidence / ("ingress-domain-attempt-" + previous["runId"] + ".json")
        ).write_text(json.dumps(previous, indent=2) + "\n", encoding="utf-8")
    report = {
        "checkedAt": datetime.datetime.now(datetime.UTC).isoformat(),
        "runId": run_id,
        "status": "BLOCKED",
        "hostname": hostname,
        "cases": {},
        "workersAccessUsed": False,
        "productionIngressAccepted": False,
        "qualification": "Disposable owned-domain DNS ownership and verified HTTPS routing only. Product domain authorization, auth cookies, hosted WorkOS UI and cross-origin acceptance remain separate.",
    }
    session = requests.Session()
    session.headers["Authorization"] = "Bearer " + token
    tunnel_id = None
    tunnel_absence_verified = False
    zone_id = None
    absent_dns_names = []
    dns_records = []
    process = None
    log = None
    server = None
    server_thread = None

    def save():
        report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    def call(label, method, path, **options):
        assert path.startswith("/") and not path.startswith("//")
        response = session.request(
            method,
            "https://api.cloudflare.com/client/v4" + path,
            timeout=(10, 25),
            allow_redirects=False,
            **options,
        )
        report["lastCase"] = label
        report["cases"][label] = {
            "httpStatus": response.status_code,
            "apiSuccess": response.json().get("success", False),
        }
        save()
        return response

    def list_tunnels(label):
        response = call(
            label,
            "GET",
            "/accounts/" + account + "/cfd_tunnel",
            params={"name": name, "is_deleted": "false"},
        )
        assert response.status_code == 200 and response.json()["success"]
        return [item for item in response.json()["result"] if item["name"] == name]

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *arguments):
            pass

        def do_GET(self):
            allowed = self.headers.get("Host") == hostname and self.path == "/health"
            self.send_response(200 if allowed else 404)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            self.wfile.write(
                ("nmt-owned-ingress-" + run_id).encode() if allowed else b"not found"
            )

    try:
        zones = call(
            "readApprovedZone",
            "GET",
            "/zones",
            params={"name": domain, "account.id": account},
        )
        assert zones.status_code == 200 and zones.json()["success"]
        matching = [item for item in zones.json()["result"] if item["name"] == domain]
        assert len(matching) == 1
        zone_id = matching[0]["id"]
        for dns_name in [hostname, challenge_name]:
            response = call(
                "verifyAbsentDns-" + str(len(absent_dns_names)),
                "GET",
                "/zones/" + zone_id + "/dns_records",
                params={"name": dns_name},
            )
            assert response.status_code == 200 and response.json()["result"] == []
            absent_dns_names.append(dns_name)
        assert not list_tunnels("verifyAbsentTunnel")
        tunnel_absence_verified = True
        created = call(
            "createOwnedTunnel",
            "POST",
            "/accounts/" + account + "/cfd_tunnel",
            json={"name": name, "config_src": "cloudflare"},
        )
        assert created.status_code == 200 and created.json()["success"]
        value = created.json()["result"]
        tunnel_id = str(uuid.UUID(value["id"]))
        tunnel_token = value.get("token")
        if not tunnel_token:
            response = call(
                "retrieveOwnedTunnelToken",
                "GET",
                "/accounts/" + account + "/cfd_tunnel/" + tunnel_id + "/token",
            )
            assert response.status_code == 200 and response.json()["success"]
            tunnel_token = response.json()["result"]
        token_file = directory / "owned-tunnel-token.txt"
        token_file.write_text(tunnel_token, encoding="utf-8")
        current = json.loads(registry_path.read_text(encoding="utf-8"))
        current["ingress-poc-tunnel-" + run_id] = {"file": str(token_file)}
        registry_path.write_text(json.dumps(current, indent=2) + "\n", encoding="utf-8")
        report["tunnelId"] = tunnel_id
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server.daemon_threads = True
        server_thread = threading.Thread(target=server.serve_forever, daemon=True)
        server_thread.start()
        configured = call(
            "configureOwnedIngress",
            "PUT",
            "/accounts/" + account + "/cfd_tunnel/" + tunnel_id + "/configurations",
            json={
                "config": {
                    "ingress": [
                        {
                            "hostname": hostname,
                            "service": "http://127.0.0.1:" + str(server.server_port),
                        },
                        {"service": "http_status:404"},
                    ]
                }
            },
        )
        assert configured.status_code == 200 and configured.json()["success"]
        for record in [
            {
                "type": "CNAME",
                "name": hostname,
                "content": tunnel_id + ".cfargotunnel.com",
                "proxied": True,
                "ttl": 1,
                "comment": marker,
            },
            {
                "type": "TXT",
                "name": challenge_name,
                "content": challenge,
                "ttl": 60,
                "comment": marker,
            },
        ]:
            created = call(
                "createOwnedDns-" + record["type"],
                "POST",
                "/zones/" + zone_id + "/dns_records",
                json=record,
            )
            assert created.status_code == 200 and created.json()["success"]
            dns_records.append(created.json()["result"])
        report["dnsRecordIds"] = [record["id"] for record in dns_records]
        tool = json.loads(
            (private / "resend-tunnel-client.json").read_text(encoding="utf-8")
        )
        binary = pathlib.Path(tool["file"])
        assert hashlib.sha256(binary.read_bytes()).hexdigest() == tool["sha256"]
        log = (directory / "tunnel.log").open("w", encoding="utf-8")
        process = subprocess.Popen(
            [
                str(binary),
                "tunnel",
                "--no-autoupdate",
                "--protocol",
                "http2",
                "run",
                "--token-file",
                str(token_file),
            ],
            cwd=directory,
            stdout=log,
            stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        deadline = time.monotonic() + 180
        ownership_observed = False
        https_observed = False
        while time.monotonic() < deadline:
            assert process.poll() is None, "Owned tunnel process exited"
            try:
                if not ownership_observed:
                    dns = requests.get(
                        "https://cloudflare-dns.com/dns-query",
                        headers={"Accept": "application/dns-json"},
                        params={"name": challenge_name, "type": "TXT"},
                        timeout=(5, 10),
                    )
                    ownership_observed = dns.status_code == 200 and any(
                        item.get("type") == 16
                        and item.get("data", "").strip('"') == challenge
                        for item in dns.json().get("Answer", [])
                    )
                health = requests.get(
                    "https://" + hostname + "/health", timeout=(5, 10)
                )
                https_observed = (
                    health.status_code == 200
                    and health.text == "nmt-owned-ingress-" + run_id
                )
            except (requests.RequestException, ValueError):
                pass
            if ownership_observed and https_observed:
                break
            time.sleep(2)
        assert ownership_observed, "Public TXT ownership proof was not observed"
        assert https_observed, "Owned-domain HTTPS readiness was not observed"
        report["cases"]["publicTxtOwnership"] = {
            "status": "PASS",
            "resolver": "Cloudflare DNS over HTTPS",
        }
        report["cases"]["ownedHostnameHttps"] = {
            "httpStatus": 200,
            "tlsCertificateVerificationEnabled": True,
            "expectedOriginBodyMatched": True,
        }
        denied = requests.get(
            "https://" + hostname + "/not-a-public-route", timeout=(5, 10)
        )
        assert denied.status_code == 404
        report["cases"]["unconfiguredPathDenied"] = {"httpStatus": 404}
        wrong_host = requests.get(
            "http://127.0.0.1:" + str(server.server_port) + "/health",
            headers={"Host": "foreign.invalid"},
            timeout=10,
        )
        assert wrong_host.status_code == 404
        report["cases"]["originHostMismatchDenied"] = {
            "httpStatus": 404,
            "qualification": "Controlled local negative fixture",
        }
        report["allRequiredChecksPassed"] = True
    except (
        requests.RequestException,
        OSError,
        ValueError,
        KeyError,
        AssertionError,
    ) as error:
        report["errorClass"] = type(error).__name__
        report["blocker"] = (
            (
                str(error)
                or "Expectation failed after " + report.get("lastCase", "setup")
            )
            if isinstance(error, AssertionError)
            else "Provider or network operation did not complete"
        )
    finally:
        cleanup = {}
        if process:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=10)
            cleanup["ownedTunnelProcessStopped"] = process.poll() is not None
        if log:
            log.close()
        if server:
            port = server.server_port
            server.shutdown()
            server.server_close()
            server_thread.join(timeout=5)
            with socket.socket() as probe:
                probe.settimeout(1)
                cleanup["localOriginClosed"] = (
                    probe.connect_ex(("127.0.0.1", port)) != 0
                )
        try:
            if zone_id:
                # Reconcile any lost create response only for names proved
                # absent, matching this run's unique ownership comment.
                for dns_name in absent_dns_names:
                    response = call(
                        "reconcileOwnedDns-" + str(len(dns_records)),
                        "GET",
                        "/zones/" + zone_id + "/dns_records",
                        params={"name": dns_name},
                    )
                    assert response.status_code == 200
                    for record in response.json()["result"]:
                        assert record.get("comment") == marker, (
                            "Unexpected record owner; retain for inspection"
                        )
                        if record["id"] not in {item["id"] for item in dns_records}:
                            dns_records.append(record)
                removed = []
                for record in dns_records:
                    assert (
                        record["name"] in absent_dns_names
                        and record.get("comment") == marker
                    )
                    path = "/zones/" + zone_id + "/dns_records/" + record["id"]
                    result = call("deleteOwnedDns-" + record["type"], "DELETE", path)
                    absent = call("ownedDnsAbsent-" + record["type"], "GET", path)
                    removed.append(
                        result.status_code == 200 and absent.status_code == 404
                    )
                cleanup["ownedDnsRecordsRemoved"] = all(removed)
        except (
            requests.RequestException,
            OSError,
            ValueError,
            KeyError,
            AssertionError,
        ) as error:
            cleanup["ownedDnsRecordsRemoved"] = False
            report["dnsCleanupErrorClass"] = type(error).__name__
        try:
            if tunnel_id is None and tunnel_absence_verified:
                owned = list_tunnels("reconcileUnknownTunnelCreate")
                assert len(owned) <= 1
                tunnel_id = owned[0]["id"] if owned else None
            if tunnel_id:
                path = "/accounts/" + account + "/cfd_tunnel/" + tunnel_id
                current = call("verifyOwnedTunnelBeforeDelete", "GET", path)
                assert (
                    current.status_code == 200
                    and current.json()["result"]["name"] == name
                )
                call("clearOwnedTunnelConnections", "DELETE", path + "/connections")
                result = call("deleteOwnedTunnel", "DELETE", path)
                assert result.status_code == 200 and result.json()["success"]
                final = call("ownedTunnelDeletedState", "GET", path)
                cleanup["ownedTunnelDeleted"] = final.status_code == 404 or bool(
                    final.json().get("result", {}).get("deleted_at")
                )
            parent = call(
                "sharedCloudflareKeyRetained",
                "GET",
                "/zones",
                params={"name": domain, "account.id": account},
            )
            cleanup["sharedKeyRetained"] = (
                parent.status_code == 200 and parent.json()["success"]
            )
        except (
            requests.RequestException,
            OSError,
            ValueError,
            KeyError,
            AssertionError,
        ) as error:
            cleanup["ownedTunnelDeleted"] = False
            report["tunnelCleanupErrorClass"] = type(error).__name__
        report["cleanup"] = cleanup
        report["dnsRecordsCreated"] = len(dns_records)
        report["namedTunnelCreated"] = tunnel_id is not None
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
                    "ownedDomainPrimitive": report["status"],
                    "cases": len(report["cases"]),
                    "cleanup": cleanup,
                }
            )
        )
    return 0 if report["status"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
