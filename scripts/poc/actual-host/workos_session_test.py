"""Real WorkOS session primitives; server-retrieved codes do not prove inbox delivery."""

import argparse
import datetime
import json
import pathlib
import secrets
import time
import uuid

import requests
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from workos_provider_test import decode_part

ROOT = pathlib.Path(__file__).resolve().parents[3]
EVIDENCE = ROOT / "docs/poc/evidence/2026-11-16-actual-host"
MAGIC_GRANT = "urn:workos:oauth:grant-type:magic-auth:code"


class WorkOSSessionPoc:
    def __init__(self, private_directory, authentication_method):
        references = json.loads(
            (private_directory / "provider-secret-refs.json").read_text(
                encoding="utf-8"
            )
        )
        settings = json.loads(
            (private_directory / "provider-settings.json").read_text(encoding="utf-8")
        )
        self.api_key = (
            pathlib.Path(references["workos-api-key"]["file"])
            .read_text(encoding="utf-8")
            .strip()
        )
        self.client_id = settings["workosClientId"]
        self.authentication_method = authentication_method
        self.expected_issuer = settings.get(
            "workosIssuer", "https://api.workos.com/user_management/" + self.client_id
        )
        self.run_id = "nmt-poc-" + uuid.uuid4().hex
        self.email = "session@" + self.run_id + ".test"
        self.user_id = None
        self.directory = private_directory / self.run_id
        self.directory.mkdir(mode=0o700)
        filename = (
            "workos-magic-auth.json"
            if authentication_method == "magic"
            else "workos-password-session.json"
        )
        self.report_path = EVIDENCE / filename
        self.report = {
            "checkedAt": datetime.datetime.now(datetime.UTC).isoformat(),
            "runId": self.run_id,
            "provider": "Real WorkOS via verified TLS",
            "credentialSource": "Recovered existing API-key file reference; no new key requested",
            "scope": "Real provider authentication and session protocol using a server-retrieved code; signed JWT, refresh and owned-session revocation",
            "authenticationMethod": authentication_method,
            "codeCustody": "Provider-issued code retrieved through the documented authorized custom-delivery API; no inbox proof, code never printed or stored in repository",
            "recipient": "Unique reserved .test domain identity; WorkOS suppresses actual email delivery. Avoids existing SSO policy for example.com",
            "realInboxDeliveryOrOwnershipProved": False,
            "hostedBrowserFlowProved": False,
            "emailVerifiedAdminOverrideUsed": False,
            "apiKeyDeliveredToGuestOrWorker": False,
            "authenticationPrimitivesStatus": "NOT_RUN",
            "cases": {},
        }

    def save(self):
        self.report_path.write_text(
            json.dumps(self.report, indent=2) + "\n", encoding="utf-8"
        )

    def call(self, name, method, path, expected=(200,), body=None):
        response = requests.request(
            method,
            "https://api.workos.com" + path,
            headers={"Authorization": "Bearer " + self.api_key},
            json=body,
            timeout=(10, 30),
            allow_redirects=False,
        )
        value = response.json() if response.content else {}
        passed = response.status_code in expected
        self.report["cases"][name] = {
            "httpStatus": response.status_code,
            "expected": list(expected),
            "code": value.get("code") or value.get("error"),
            "passed": passed,
        }
        # Codes/tokens can be returned under code/data fields. Only error codes
        # from failed requests belong in public diagnostics.
        if response.status_code < 400:
            self.report["cases"][name]["code"] = None
        self.save()
        print(
            json.dumps(
                {"case": name, "httpStatus": response.status_code, "passed": passed}
            ),
            flush=True,
        )
        assert passed, name
        return value

    def authenticate(self, name, grant_type, expected=(200,), **values):
        return self.call(
            name,
            "POST",
            "/user_management/authenticate",
            expected,
            {
                "client_id": self.client_id,
                "client_secret": self.api_key,
                "grant_type": grant_type,
                **values,
            },
        )

    def verify_token(self, name, token, keys):
        encoded_header, encoded_payload, encoded_signature = token.split(".")
        header = json.loads(decode_part(encoded_header))
        payload = json.loads(decode_part(encoded_payload))
        self.report["observedTokenMetadata"] = {
            "algorithm": header.get("alg"),
            "issuer": payload.get("iss"),
            "subjectMatched": payload.get("sub") == self.user_id,
            "expectedIssuerMatched": payload.get("iss") == self.expected_issuer,
            "notExpired": payload.get("exp", 0) > time.time(),
            "sessionIdHasExpectedPrefix": str(payload.get("sid", "")).startswith(
                "session_"
            ),
        }
        self.save()
        assert header["alg"] == "RS256"
        jwk = next(key for key in keys if key["kid"] == header["kid"])
        assert jwk["kty"] == "RSA"
        public = rsa.RSAPublicNumbers(
            int.from_bytes(decode_part(jwk["e"]), "big"),
            int.from_bytes(decode_part(jwk["n"]), "big"),
        ).public_key()
        message = (encoded_header + "." + encoded_payload).encode()
        signature = decode_part(encoded_signature)
        public.verify(signature, message, padding.PKCS1v15(), hashes.SHA256())
        assert payload["sub"] == self.user_id
        assert payload["iss"] == self.expected_issuer
        assert payload["iat"] <= time.time() + 60 < payload["exp"]
        assert payload["sid"].startswith("session_")
        modified = bytes([signature[0] ^ 1]) + signature[1:]
        try:
            public.verify(modified, message, padding.PKCS1v15(), hashes.SHA256())
            raise AssertionError("Modified signature accepted")
        except InvalidSignature:
            pass
        self.report["cases"][name] = {
            "passed": True,
            "selectedClientJwksSignatureVerified": True,
            "subjectAndIssuerMatched": True,
            "notExpired": True,
            "modifiedSignatureRejected": True,
            "algorithm": "RS256",
        }
        self.save()
        return payload

    def initial_authentication(self, password):
        if self.authentication_method == "magic":
            magic = self.call(
                "CreateMagicAuth",
                "POST",
                "/user_management/magic_auth",
                (200, 201),
                {"email": self.email},
            )
            assert magic["user_id"] == self.user_id
            code = magic["code"]
            wrong = "000000" if code != "000000" else "000001"
            denied = self.authenticate(
                "WrongMagicCodeDenied",
                MAGIC_GRANT,
                (400, 401, 403),
                email=self.email,
                code=wrong,
            )
            assert not denied.get("access_token")
            return self.authenticate(
                "MagicAuthentication", MAGIC_GRANT, email=self.email, code=code
            )

        denied = self.authenticate(
            "WrongPasswordDenied",
            "password",
            (400, 401, 403),
            email=self.email,
            password="Deliberately-wrong-POC-password",
        )
        assert not denied.get("access_token")
        assert denied.get("code") == "invalid_credentials"
        challenge = self.authenticate(
            "PasswordVerificationChallenge",
            "password",
            (403,),
            email=self.email,
            password=password,
        )
        assert challenge["code"] == "email_verification_required"
        verification = self.call(
            "RetrieveOwnVerificationCode",
            "GET",
            "/user_management/email_verification/" + challenge["email_verification_id"],
        )
        assert verification["user_id"] == self.user_id
        code = verification["code"]
        grant = "urn:workos:oauth:grant-type:email-verification:code"
        wrong = "000000" if code != "000000" else "000001"
        denied = self.authenticate(
            "WrongVerificationCodeDenied",
            grant,
            (400, 401, 403),
            code=wrong,
            pending_authentication_token=challenge["pending_authentication_token"],
        )
        assert not denied.get("access_token")
        return self.authenticate(
            "PasswordVerificationAuthentication",
            grant,
            code=code,
            pending_authentication_token=challenge["pending_authentication_token"],
        )

    def checks(self):
        metadata = self.call(
            "SelectedClientMetadata",
            "GET",
            "/user_management/" + self.client_id + "/.well-known/openid-configuration",
        )
        assert metadata["issuer"] == self.expected_issuer
        self.report["selectedClientIssuer"] = metadata["issuer"]
        password = "Nmt-Poc-" + secrets.token_urlsafe(28)
        created = self.call(
            "CreateOwnedIdentity",
            "POST",
            "/user_management/users",
            (201,),
            {
                "email": self.email,
                "password": password,
                "email_verified": False,
                "metadata": {"nmt_poc_run": self.run_id},
            },
        )
        self.user_id = created["id"]
        (self.directory / "owned-identity.json").write_text(
            json.dumps(
                {"userId": self.user_id, "email": self.email, "runId": self.run_id}
            ),
            encoding="utf-8",
        )
        assert created["email_verified"] is False
        self.report["ownedUserId"] = self.user_id
        authenticated = self.initial_authentication(password)
        assert authenticated["user"]["id"] == self.user_id
        assert authenticated["user"]["email_verified"] is True
        self.report["providerVerifiedUserAfterCodeExchange"] = True

        jwks = requests.get(
            "https://api.workos.com/sso/jwks/" + self.client_id,
            timeout=(10, 30),
            allow_redirects=False,
        )
        self.report["jwksHttpStatus"] = jwks.status_code
        self.save()
        assert jwks.status_code == 200
        keys = jwks.json()["keys"]
        original = self.verify_token(
            "SignedAccessToken", authenticated["access_token"], keys
        )
        refreshed = self.authenticate(
            "RefreshAuthentication",
            "refresh_token",
            refresh_token=authenticated["refresh_token"],
        )
        renewed = self.verify_token(
            "SignedRefreshedToken", refreshed["access_token"], keys
        )
        assert renewed["sid"] == original["sid"]
        self.report["refreshTokenRotated"] = (
            refreshed["refresh_token"] != authenticated["refresh_token"]
        )
        sessions = self.call(
            "ListOwnedSessions",
            "GET",
            "/user_management/users/" + self.user_id + "/sessions",
        )
        assert any(
            item["id"] == renewed["sid"] and item["status"] == "active"
            for item in sessions["data"]
        )
        self.call(
            "RevokeOwnedSession",
            "POST",
            "/user_management/sessions/revoke",
            (200, 204),
            {"session_id": renewed["sid"]},
        )
        denied_refresh = self.authenticate(
            "RevokedRefreshDenied",
            "refresh_token",
            (400, 401, 403),
            refresh_token=refreshed["refresh_token"],
        )
        assert not denied_refresh.get("access_token")

    def cleanup(self):
        if not self.user_id:
            self.report["cleanup"] = {"ownedUserCreated": False}
            return
        existing = self.call(
            "VerifyOwnedIdentity", "GET", "/user_management/users/" + self.user_id
        )
        assert existing["email"] == self.email
        assert existing["metadata"]["nmt_poc_run"] == self.run_id
        self.call(
            "DeleteOwnedIdentity",
            "DELETE",
            "/user_management/users/" + self.user_id,
            (200, 204),
        )
        self.call(
            "DeletedIdentityAbsent",
            "GET",
            "/user_management/users/" + self.user_id,
            (404,),
        )
        self.report["cleanup"] = {
            "ownedIdentityDeleted": True,
            "subsequentReadHttpStatus": 404,
            "sharedApiKeyRetained": True,
            "ordinaryUsersOrSettingsChanged": False,
        }

    def run(self):
        self.save()
        succeeded = False
        try:
            self.checks()
            succeeded = True
        finally:
            cleanup_succeeded = False
            try:
                self.cleanup()
                cleanup_succeeded = True
            finally:
                self.report["authenticationPrimitivesStatus"] = (
                    "PASS" if succeeded and cleanup_succeeded else "FAIL"
                )
                self.save()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--private-directory", type=pathlib.Path, required=True)
    parser.add_argument(
        "--authentication-method", choices=["password", "magic"], default="password"
    )
    arguments = parser.parse_args()
    WorkOSSessionPoc(arguments.private_directory, arguments.authentication_method).run()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # noqa: BLE001 -- never print credential-bearing provider exceptions.
        print(json.dumps({"errorType": type(error).__name__}))
        raise SystemExit(1)
