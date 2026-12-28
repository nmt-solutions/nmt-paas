"""Real GitHub App source-read checks; revoke only tokens created by this POC."""

import argparse
import base64
import datetime
import hashlib
import json
import pathlib
import re
import tarfile
import time
import urllib.parse
import uuid

import requests
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

ROOT = pathlib.Path(__file__).resolve().parents[3]
EVIDENCE = ROOT / "docs/poc/evidence/2026-11-16-actual-host"
REPOSITORY = "nmt-solutions/nmt-paas"


def encode_url(value):
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode()


def load_private_key(value):
    # A single secure field may preserve, escape or flatten PEM line breaks.
    normalized = value.replace("\\n", "\n").replace("\\r", "")
    match = re.fullmatch(
        r"\s*-----BEGIN (RSA PRIVATE KEY|PRIVATE KEY)-----\s*"
        r"([A-Za-z0-9+/=\s]+)-----END \1-----\s*",
        normalized,
    )
    assert match is not None, "Expected an unencrypted PEM private key"
    encoded = re.sub(r"\s+", "", match.group(2))
    decoded = base64.b64decode(encoded, validate=True)
    key = serialization.load_der_private_key(decoded, password=None)
    assert isinstance(key, rsa.RSAPrivateKey)
    return key


class GitHubAppPoc:
    def __init__(self, private_directory, use_existing_pat=False):
        references = json.loads(
            (private_directory / "provider-secret-refs.json").read_text(
                encoding="utf-8"
            )
        )
        settings = json.loads(
            (private_directory / "provider-settings.json").read_text(encoding="utf-8")
        )
        self.use_existing_pat = use_existing_pat
        self.signing_key = None
        self.pat = None
        if use_existing_pat:
            reference = (
                references.get("github-management-pat")
                or references["ghcr-publisher-token"]
            )
            self.pat = (
                pathlib.Path(reference["file"]).read_text(encoding="utf-8").strip()
            )
        else:
            secret = pathlib.Path(
                references["github-app-private-key"]["file"]
            ).read_text(encoding="utf-8")
            self.signing_key = load_private_key(secret)
        self.client_id = settings["githubAppClientId"]
        self.run_id = "nmt-poc-app-" + uuid.uuid4().hex
        self.directory = private_directory / self.run_id
        self.directory.mkdir(mode=0o700)
        self.owned_tokens = {}
        self.report_path = EVIDENCE / (
            "github-pat-source.json" if use_existing_pat else "github-app-provider.json"
        )
        self.report = {
            "checkedAt": datetime.datetime.now(datetime.UTC).isoformat(),
            "runId": self.run_id,
            "repository": REPOSITORY,
            "clientId": self.client_id,
            "scope": "App JWT, repository-scoped read tokens, pinned source download and owned-token revocation; no repository/App settings changed",
            "credentialMode": "Existing shared PAT"
            if use_existing_pat
            else "App signing key",
            "privateKeyDeliveredToGuestOrWorker": False,
            "cases": {},
            "appSourcePrimitivesStatus": "NOT_RUN",
            "sourceTransportStatus": "NOT_RUN",
            "p15Status": "BLOCKED_PENDING_FULL_IDENTITY_SOURCE_AND_INGRESS_ACCEPTANCE",
        }
        if use_existing_pat:
            self.report["scope"] = (
                "Read-only repository/branch/commit and pinned archive transport using the existing management PAT; not App JWT or installation-token verification"
            )
            self.report["appSourcePrimitivesStatus"] = (
                "UNTESTED_REQUIRES_APP_AUTHENTICATION"
            )

    def save(self):
        self.report_path.write_text(
            json.dumps(self.report, indent=2) + "\n", encoding="utf-8"
        )

    def jwt(self, invalid_signature=False):
        assert self.signing_key is not None
        now = int(time.time())
        header = encode_url(b'{"alg":"RS256","typ":"JWT"}')
        payload = encode_url(
            json.dumps(
                {"iat": now - 60, "exp": now + 300, "iss": self.client_id},
                separators=(",", ":"),
            ).encode()
        )
        message = header + "." + payload
        signature = self.signing_key.sign(
            message.encode(), padding.PKCS1v15(), hashes.SHA256()
        )
        if invalid_signature:
            signature = bytes([signature[0] ^ 1]) + signature[1:]
        return message + "." + encode_url(signature)

    def call(self, name, credential, method, path, expected=(200,), body=None):
        response = requests.request(
            method,
            "https://api.github.com" + path,
            headers={
                "Authorization": "Bearer " + credential,
                "Accept": "application/vnd.github+json",
            },
            json=body,
            timeout=(10, 30),
            allow_redirects=False,
        )
        passed = response.status_code in expected
        self.report["cases"][name] = {
            "httpStatus": response.status_code,
            "expected": list(expected),
            "passed": passed,
        }
        self.save()
        print(
            json.dumps(
                {"case": name, "httpStatus": response.status_code, "passed": passed}
            ),
            flush=True,
        )
        assert passed, name
        return response

    def installation_token(
        self, name, app_jwt, installation_id, repository_id, contents
    ):
        permissions = {"metadata": "read"}
        if contents:
            permissions["contents"] = "read"
        response = self.call(
            name + "CreateToken",
            app_jwt,
            "POST",
            f"/app/installations/{installation_id}/access_tokens",
            (201,),
            {"repository_ids": [repository_id], "permissions": permissions},
        ).json()
        token = response["token"]
        # Register custody immediately so all later failures still revoke it.
        self.owned_tokens[name] = token
        assert response["permissions"].get("contents") == ("read" if contents else None)
        self.report["cases"][name + "CreateToken"].update(
            {
                "expiresAt": response["expires_at"],
                "permissions": response["permissions"],
                "repositorySelection": response.get("repository_selection"),
            }
        )
        self.save()
        return token

    def download_source(self, token, commit):
        response = self.call(
            "PinnedSourceRedirect",
            token,
            "GET",
            f"/repos/{REPOSITORY}/tarball/{commit}",
            (302,),
        )
        location = response.headers["Location"]
        parsed = urllib.parse.urlsplit(location)
        assert parsed.scheme == "https" and parsed.hostname == "codeload.github.com"
        assert parsed.path.startswith("/" + REPOSITORY + "/")
        destination = self.directory / "source.tar.gz"
        total = 0
        checksum = hashlib.sha256()
        # GitHub supplies a short-lived codeload URL. Do not forward the App
        # bearer or log that URL, whose query may itself carry a credential.
        download = requests.get(
            location, timeout=(10, 60), stream=True, allow_redirects=False
        )
        try:
            assert download.status_code == 200
            with destination.open("xb") as output:
                for chunk in download.iter_content(chunk_size=1024 * 1024):
                    total += len(chunk)
                    assert total <= 64 * 1024 * 1024
                    checksum.update(chunk)
                    output.write(chunk)
        finally:
            download.close()
        count = 0
        advertised_bytes = 0
        with tarfile.open(destination, mode="r|gz") as archive:
            for member in archive:
                count += 1
                advertised_bytes += member.size
                assert count <= 100000 and advertised_bytes <= 256 * 1024 * 1024
                assert not pathlib.PurePosixPath(member.name).is_absolute()
                assert ".." not in pathlib.PurePosixPath(member.name).parts
        self.report["sourceArchive"] = {
            "commit": commit,
            "bytes": total,
            "sha256": checksum.hexdigest(),
            "archiveMembersInspectedWithoutExtraction": count,
            "credentialBearingUrlRecorded": False,
            "privateArchiveRetainedForAgentFollowup": True,
        }
        self.save()

    def source_checks(self):
        app_jwt = self.jwt()
        app = self.call("AppAuthentication", app_jwt, "GET", "/app").json()
        self.report["app"] = {
            "id": app["id"],
            "slug": app["slug"],
            "permissions": app["permissions"],
            "events": app["events"],
        }
        self.call("InvalidAppSignatureDenied", self.jwt(True), "GET", "/app", (401,))
        installation_response = self.call(
            "RepositoryInstallation",
            app_jwt,
            "GET",
            f"/repos/{REPOSITORY}/installation",
            (200, 404),
        )
        if installation_response.status_code == 404:
            self.report["appSourcePrimitivesStatus"] = (
                "BLOCKED_APP_INSTALLATION_MISSING"
            )
            self.report["missing"] = (
                "Install the existing App on nmt-solutions/nmt-paas"
            )
            return False
        installation = installation_response.json()
        self.report["installationId"] = installation["id"]
        if installation["permissions"].get("contents") not in ["read", "write"]:
            self.report["appSourcePrimitivesStatus"] = "BLOCKED_APP_CONTENTS_PERMISSION"
            self.report["missing"] = (
                "Grant the existing App repository Contents read permission"
            )
            return False

        # Obtain the repository ID with a short-lived installation token, then
        # issue downscoped tokens restricted to this exact existing repository.
        initial = self.call(
            "InitialReadToken",
            app_jwt,
            "POST",
            f"/app/installations/{installation['id']}/access_tokens",
            (201,),
            {
                "repositories": ["nmt-paas"],
                "permissions": {"contents": "read", "metadata": "read"},
            },
        ).json()
        self.owned_tokens["discovery"] = initial["token"]
        repository = self.call(
            "AppRepositoryRead", initial["token"], "GET", f"/repos/{REPOSITORY}"
        ).json()
        assert repository["full_name"].lower() == REPOSITORY
        read_token = self.installation_token(
            "sourceRead", app_jwt, installation["id"], repository["id"], True
        )
        branch = repository["default_branch"]
        selected = urllib.parse.quote(branch, safe="")
        commit = self.call(
            "SelectedBranchCommit",
            read_token,
            "GET",
            f"/repos/{REPOSITORY}/commits/{selected}",
        ).json()["sha"]
        assert re.fullmatch(r"[0-9a-f]{40,64}", commit)
        self.report["selectedSource"] = {
            "repositoryId": repository["id"],
            "branch": branch,
            "branchSelection": "Repository default; no deployed-branch setting changed",
            "commit": commit,
        }
        metadata_only = self.installation_token(
            "metadataOnly", app_jwt, installation["id"], repository["id"], False
        )
        self.call(
            "MetadataOnlySourceDenied",
            metadata_only,
            "GET",
            f"/repos/{REPOSITORY}/commits/{commit}",
            (403,),
        )
        self.download_source(read_token, commit)
        return True

    def pat_source_checks(self):
        assert self.pat is not None
        self.call("ExistingPatAuthentication", self.pat, "GET", "/user")
        repository = self.call(
            "PatRepositoryRead", self.pat, "GET", f"/repos/{REPOSITORY}"
        ).json()
        assert repository["full_name"].lower() == REPOSITORY
        branch = repository["default_branch"]
        selected = urllib.parse.quote(branch, safe="")
        branch_info = self.call(
            "PatSelectedBranchRead",
            self.pat,
            "GET",
            f"/repos/{REPOSITORY}/branches/{selected}",
        ).json()
        commit = branch_info["commit"]["sha"]
        assert re.fullmatch(r"[0-9a-f]{40,64}", commit)
        pinned = self.call(
            "PatPinnedCommitRead",
            self.pat,
            "GET",
            f"/repos/{REPOSITORY}/commits/{commit}",
        ).json()
        assert pinned["sha"] == commit
        self.report["selectedSource"] = {
            "repositoryId": repository["id"],
            "branch": branch,
            "branchSelection": "Repository default; no deployed-branch setting changed",
            "commit": commit,
        }
        self.call(
            "InvalidCredentialDenied",
            "nmt-poc-deliberately-invalid-credential",
            "GET",
            f"/repos/{REPOSITORY}",
            (401,),
        )
        self.download_source(self.pat, commit)
        return True

    def cleanup(self):
        failures = []
        for name, token in self.owned_tokens.items():
            try:
                self.call(
                    name + "Revoke", token, "DELETE", "/installation/token", (204,)
                )
                self.call(
                    name + "RevokedReadDenied",
                    token,
                    "GET",
                    f"/repos/{REPOSITORY}",
                    (401,),
                )
            except Exception as error:  # noqa: BLE001 -- keep trying all owned tokens without leaking exception contents.
                failures.append({"tokenLabel": name, "errorType": type(error).__name__})
        self.report["cleanup"] = {
            "createdTokens": len(self.owned_tokens),
            "revocationFailures": failures,
            "sharedPatAndAppPrivateKeyRevoked": False,
            "repositoryOrAppConfigurationChanged": False,
        }
        self.save()
        assert not failures

    def run(self):
        self.save()
        succeeded = False
        try:
            succeeded = (
                self.pat_source_checks()
                if self.use_existing_pat
                else self.source_checks()
            )
        finally:
            self.cleanup()
            self.report["sourceTransportStatus"] = "PASS" if succeeded else "FAIL"
            if not self.use_existing_pat:
                if succeeded:
                    self.report["appSourcePrimitivesStatus"] = "PASS"
                elif self.report["appSourcePrimitivesStatus"] == "NOT_RUN":
                    self.report["appSourcePrimitivesStatus"] = "FAIL"
            self.save()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--private-directory", type=pathlib.Path, required=True)
    parser.add_argument("--use-existing-pat", action="store_true")
    arguments = parser.parse_args()
    GitHubAppPoc(
        arguments.private_directory, use_existing_pat=arguments.use_existing_pat
    ).run()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # noqa: BLE001 -- never expose credential-bearing HTTP exceptions.
        print(json.dumps({"errorType": type(error).__name__}))
        raise SystemExit(1)
