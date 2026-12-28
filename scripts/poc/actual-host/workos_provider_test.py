import argparse
import base64
import hashlib
import json
import pathlib
import secrets
import time

import requests
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa


def decode_part(value):
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--settings", required=True)
    parser.add_argument("--key-file", required=True)
    parser.add_argument("--private-directory", required=True)
    parser.add_argument("--verification-code-file")
    parser.add_argument("--send-verification", action="store_true")
    args = parser.parse_args()
    directory = pathlib.Path(args.private_directory)
    settings = json.loads(pathlib.Path(args.settings).read_text())
    api_key = pathlib.Path(args.key_file).read_text().strip()
    state_file = directory / "workos-private-state.json"
    report_file = directory / "workos-report.json"
    report = {"provider": "WorkOS", "checkedAtEpoch": int(time.time()), "cases": {}}
    if report_file.exists():
        report = json.loads(report_file.read_text())
    session = requests.Session()
    session.headers["Authorization"] = "Bearer " + api_key

    def call(name, method, path, body=None):
        response = session.request(
            method,
            "https://api.workos.com" + path,
            json=body,
            timeout=30,
            allow_redirects=False,
        )
        try:
            content = response.json()
        except ValueError:
            content = {}
        report["cases"][name] = {
            "httpStatus": response.status_code,
            "code": content.get("code"),
            "requestId": content.get("request_id"),
        }
        report_file.write_text(json.dumps(report, indent=2) + "\n")
        return response.status_code, content

    status, _ = call("authorizedApiAccess", "GET", "/user_management/users?limit=1")
    if status != 200:
        report["status"] = (
            "BLOCKED: supplied key did not establish User Management API access"
        )
        report_file.write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps(report))
        return 1

    if args.send_verification:
        state = json.loads(state_file.read_text())
        status, _ = call(
            "sendVerificationEmail",
            "POST",
            "/user_management/users/" + state["userId"] + "/email_verification/send",
            {},
        )
        report["status"] = (
            "WAITING_FOR_SECURE_VERIFICATION_CODE"
            if status == 200
            else "BLOCKED: provider did not send the verification message"
        )
        report_file.write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps(report))
        return 0

    if args.verification_code_file:
        state = json.loads(state_file.read_text())
        code = pathlib.Path(args.verification_code_file).read_text().strip()
        status, authenticated = call(
            "emailVerificationAuthentication",
            "POST",
            "/user_management/authenticate",
            {
                "client_id": settings["workosClientId"],
                "client_secret": api_key,
                "grant_type": "urn:workos:oauth:grant-type:email-verification:code",
                "code": code,
                "pending_authentication_token": state["pendingAuthenticationToken"],
            },
        )
    else:
        local, domain = settings["resendTestRecipient"].split("@", 1)
        email = local + "+nmt-poc-" + secrets.token_hex(4) + "@" + domain
        password = "Nmt-Poc-" + secrets.token_urlsafe(24)
        status, created = call(
            "createDisposableIdentity",
            "POST",
            "/user_management/users",
            {"email": email, "password": password, "email_verified": False},
        )
        if status not in [200, 201] or not created.get("id"):
            report["status"] = "BLOCKED: disposable test identity creation failed"
            report_file.write_text(json.dumps(report, indent=2) + "\n")
            print(json.dumps(report))
            return 1
        state = {"userId": created["id"], "email": email, "password": password}
        state_file.write_text(json.dumps(state))
        call(
            "wrongPassword",
            "POST",
            "/user_management/authenticate",
            {
                "client_id": settings["workosClientId"],
                "client_secret": api_key,
                "grant_type": "password",
                "email": email,
                "password": "Deliberately-wrong-POC-password",
            },
        )
        status, authenticated = call(
            "passwordAuthentication",
            "POST",
            "/user_management/authenticate",
            {
                "client_id": settings["workosClientId"],
                "client_secret": api_key,
                "grant_type": "password",
                "email": email,
                "password": password,
            },
        )

    report["testIdentity"] = {
        "userId": state["userId"],
        "emailHash": hashlib.sha256(state["email"].encode()).hexdigest(),
    }
    if authenticated.get("pending_authentication_token"):
        state["pendingAuthenticationToken"] = authenticated[
            "pending_authentication_token"
        ]
        state_file.write_text(json.dumps(state))
        report["status"] = "WAITING_FOR_SECURE_VERIFICATION_CODE"
        report["challengeCode"] = authenticated.get("code")
        report_file.write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps(report))
        return 0

    token = authenticated.get("access_token")
    if status == 200 and token:
        encoded_header, encoded_payload, encoded_signature = token.split(".")
        header = json.loads(decode_part(encoded_header))
        payload = json.loads(decode_part(encoded_payload))
        jwks_response = requests.get(
            "https://api.workos.com/sso/jwks/" + settings["workosClientId"], timeout=30
        )
        jwks_response.raise_for_status()
        key = next(
            key for key in jwks_response.json()["keys"] if key["kid"] == header["kid"]
        )
        assert header["alg"] == "RS256" and key["kty"] == "RSA"
        public = rsa.RSAPublicNumbers(
            int.from_bytes(decode_part(key["e"]), "big"),
            int.from_bytes(decode_part(key["n"]), "big"),
        ).public_key()
        public.verify(
            decode_part(encoded_signature),
            (encoded_header + "." + encoded_payload).encode(),
            padding.PKCS1v15(),
            hashes.SHA256(),
        )
        assert payload["sub"] == state["userId"] and payload["exp"] > time.time()
        report["signedToken"] = {
            "signatureVerifiedAgainstClientJwks": True,
            "subjectMatchesDisposableIdentity": True,
            "notExpired": True,
            "issuer": payload.get("iss"),
            "algorithm": header["alg"],
        }
        refresh = authenticated.get("refresh_token")
        if refresh:
            _, refreshed = call(
                "refreshAuthentication",
                "POST",
                "/user_management/authenticate",
                {
                    "client_id": settings["workosClientId"],
                    "client_secret": api_key,
                    "grant_type": "refresh_token",
                    "refresh_token": refresh,
                },
            )
            refresh = refreshed.get("refresh_token", refresh)
        call(
            "deleteOwnedTestIdentity",
            "DELETE",
            "/user_management/users/" + state["userId"],
        )
        if refresh:
            call(
                "refreshAfterIdentityDeletion",
                "POST",
                "/user_management/authenticate",
                {
                    "client_id": settings["workosClientId"],
                    "client_secret": api_key,
                    "grant_type": "refresh_token",
                    "refresh_token": refresh,
                },
            )
        state_file.unlink()
        report["status"] = "AUTHENTICATION_PRIMITIVES_PASSED"
        report["scope"] = (
            "Real provider password/email challenge, signed access token and owned test identity cleanup. Hosted-browser cookies/origins and production UI authorization remain separate acceptance."
        )
    else:
        call(
            "cleanupOwnedTestIdentity",
            "DELETE",
            "/user_management/users/" + state["userId"],
        )
        state_file.unlink()
        report["status"] = (
            "BLOCKED: authentication grant did not succeed; see provider error code"
        )

    report_file.write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:  # noqa: BLE001 -- redact errors at this credential-handling CLI boundary.
        print(json.dumps({"provider": "WorkOS", "errorType": type(error).__name__}))
        raise SystemExit(1)
