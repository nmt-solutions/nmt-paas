"""Bounded GHCR checks using the single management token selected by the user."""

import argparse
import datetime
import hashlib
import json
import pathlib
import tarfile
import urllib.parse
import uuid

import requests

ROOT = pathlib.Path(__file__).resolve().parents[3]
EVIDENCE = ROOT / "docs/poc/evidence/2026-11-16-actual-host"
MAX_ARCHIVE_BYTES = 128 * 1024 * 1024
MAX_BLOB_BYTES = 96 * 1024 * 1024
MANIFEST_TYPE = "application/vnd.oci.image.manifest.v1+json"


def sha256(value):
    return "sha256:" + hashlib.sha256(value).hexdigest()


class GhcrPoc:
    def __init__(self, private_directory, archive_path):
        references = json.loads(
            (private_directory / "provider-secret-refs.json").read_text(
                encoding="utf-8"
            )
        )
        self.token = (
            pathlib.Path(references["ghcr-publisher-token"]["file"])
            .read_text(encoding="utf-8")
            .strip()
        )
        self.owner = "nmt-solutions"
        self.run_id = "nmt-poc-" + uuid.uuid4().hex
        self.packages = [self.run_id + "-a", self.run_id + "-b"]
        self.cleanup_candidates = []
        self.login = None
        self.archive_path = archive_path
        self.output_directory = private_directory / self.run_id
        self.output_directory.mkdir(mode=0o700)
        self.report_path = EVIDENCE / "ghcr-provider.json"
        self.report = {
            "checkedAt": datetime.datetime.now(datetime.UTC).isoformat(),
            "runId": self.run_id,
            "target": "Real private GHCR over verified TLS from Windows management",
            "packages": [f"ghcr.io/{self.owner}/{name}" for name in self.packages],
            "requestsVersion": requests.__version__,
            "scope": "Two unique disposable private packages; unrelated packages untouched",
            "providerCredentialsDeliveredToGuestOrWorker": False,
            "credentialTopology": "One existing user-selected management PAT; registry bearers request individual repository/action scopes",
            "cases": {},
            "remainingP14Checks": [
                "Actual host/guest import and execution of the pulled OCI archive",
                "Actual revocation of a dedicated test credential and subsequent denial",
                "Independent publisher and cleanup authority; one broad parent token does not prove separate provider principals",
            ],
        }

    def save(self):
        self.report_path.write_text(
            json.dumps(self.report, indent=2) + "\n", encoding="utf-8"
        )

    def request(self, name, method, url, expected, **arguments):
        parsed = urllib.parse.urlsplit(url)
        assert parsed.scheme == "https"
        assert parsed.hostname in ["api.github.com", "ghcr.io"]
        response = requests.request(
            method, url, timeout=(10, 60), allow_redirects=False, **arguments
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

    def api(self, name, method, path, expected=(200,)):
        return self.request(
            name,
            method,
            "https://api.github.com" + path,
            expected,
            headers={
                "Authorization": "Bearer " + self.token,
                "Accept": "application/vnd.github+json",
            },
        )

    def package_path(self, package):
        assert package in self.packages
        return f"/orgs/{self.owner}/packages/container/{package}"

    def check_credentials(self):
        response = self.api("ManagementIdentity", "GET", "/user")
        self.login = response.json()["login"]
        scopes = set(response.headers.get("X-OAuth-Scopes", "").split(", "))
        scopes.discard("")
        required = {"write:packages", "delete:packages"}
        missing = sorted(required - scopes)
        self.report["packageScopes"] = sorted(
            scope for scope in scopes if scope.endswith(":packages")
        )
        self.report["missingAuthority"] = missing
        self.report["cases"]["RequiredPackageScopes"] = {
            "required": sorted(required),
            "passed": not missing,
        }
        self.save()
        if "delete:packages" in missing:
            probe = self.package_path(self.packages[0])
            self.api("ScopeProbePackageAbsent", "GET", probe, (404,))
            # This random name was verified absent. No existing package is
            # deleted or created when demonstrating the missing permission.
            self.api("DeleteScopeProbe", "DELETE", probe, (403, 404))
        return not missing

    def registry_token(self, name, package, actions):
        assert package in self.packages
        response = self.request(
            name,
            "GET",
            "https://ghcr.io/token",
            (200,),
            params={
                "service": "ghcr.io",
                "scope": f"repository:{self.owner}/{package}:{actions}",
            },
            auth=(self.login, self.token),
        )
        return response.json()["token"]

    def registry(self, name, token, method, package, suffix, expected, **arguments):
        assert package in self.packages
        headers = arguments.pop("headers", {})
        if token is not None:
            headers["Authorization"] = "Bearer " + token
        return self.request(
            name,
            method,
            f"https://ghcr.io/v2/{self.owner}/{package}/{suffix}",
            expected,
            headers=headers,
            **arguments,
        )

    def load_image(self):
        assert 0 < self.archive_path.stat().st_size <= MAX_ARCHIVE_BYTES
        with tarfile.open(self.archive_path) as archive:
            index_file = archive.extractfile("index.json")
            assert index_file is not None
            index = json.loads(index_file.read(1024 * 1024))
            descriptor = index["manifests"][0]
            assert descriptor["mediaType"] == MANIFEST_TYPE
            manifest_file = archive.extractfile(
                "blobs/" + descriptor["digest"].replace(":", "/")
            )
            assert manifest_file is not None
            self.manifest_bytes = manifest_file.read(1024 * 1024)
            assert sha256(self.manifest_bytes) == descriptor["digest"]
            self.manifest_digest = descriptor["digest"]
            manifest = json.loads(self.manifest_bytes)
            self.blobs = {}
            total_bytes = 0
            for blob in [manifest["config"], *manifest["layers"]]:
                assert 0 <= blob["size"] <= MAX_BLOB_BYTES
                total_bytes += blob["size"]
                assert total_bytes <= MAX_ARCHIVE_BYTES
                member = archive.getmember("blobs/" + blob["digest"].replace(":", "/"))
                assert member.isfile() and member.size == blob["size"]
                stream = archive.extractfile(member)
                assert stream is not None
                body = stream.read(blob["size"] + 1)
                assert len(body) == blob["size"] and sha256(body) == blob["digest"]
                self.blobs[blob["digest"]] = body
        self.report["image"] = {
            "manifestDigest": self.manifest_digest,
            "verifiedSourceBytes": sum(map(len, self.blobs.values())),
            "source": "Previously built ordinary synthetic FE/BE/TS fixture; no source rebuild",
        }
        self.save()

    def publish(self, package):
        self.api(
            package + "InitiallyAbsent",
            "GET",
            self.package_path(package),
            (404,),
        )
        self.cleanup_candidates.append(package)
        self.report["cleanupCandidates"] = self.cleanup_candidates
        self.save()
        token = self.registry_token(package + "PublisherAuth", package, "pull,push")
        for number, (digest, body) in enumerate(self.blobs.items()):
            start = self.registry(
                f"{package}Blob{number}Start",
                token,
                "POST",
                package,
                "blobs/uploads/",
                (202,),
                data=b"",
            )
            url = urllib.parse.urljoin("https://ghcr.io", start.headers["Location"])
            parsed = urllib.parse.urlsplit(url)
            assert parsed.scheme == "https" and parsed.hostname == "ghcr.io"
            assert parsed.path.startswith(f"/v2/{self.owner}/{package}/blobs/uploads/")
            url += ("&" if parsed.query else "?") + urllib.parse.urlencode(
                {"digest": digest}
            )
            self.request(
                f"{package}Blob{number}Finish",
                "PUT",
                url,
                (201,),
                data=body,
                headers={
                    "Authorization": "Bearer " + token,
                    "Content-Type": "application/octet-stream",
                },
            )
        result = self.registry(
            package + "PublishManifest",
            token,
            "PUT",
            package,
            "manifests/poc",
            (201,),
            data=self.manifest_bytes,
            headers={"Content-Type": MANIFEST_TYPE},
        )
        assert result.headers["Docker-Content-Digest"] == self.manifest_digest
        metadata = self.api(
            package + "PrivateMetadata", "GET", self.package_path(package)
        ).json()
        assert metadata["visibility"] == "private"
        self.report["cases"][package + "PrivateMetadata"]["visibility"] = "private"
        self.save()

    def read_manifest(self, name, token, package, expected=(200,)):
        response = self.registry(
            name,
            token,
            "GET",
            package,
            "manifests/" + self.manifest_digest,
            expected,
            headers={"Accept": MANIFEST_TYPE},
        )
        if response.status_code == 200:
            assert sha256(response.content) == self.manifest_digest
        return response

    def read_blob(self, package, token, digest, expected_body):
        response = self.registry(
            package + "ReadBlob" + digest,
            token,
            "GET",
            package,
            "blobs/" + digest,
            (200, 302, 307),
            stream=True,
        )
        if response.status_code in [302, 307]:
            location = response.headers["Location"]
            response.close()
            parsed = urllib.parse.urlsplit(location)
            assert parsed.scheme == "https"
            assert parsed.hostname == "pkg-containers.githubusercontent.com"
            # Never forward the GHCR bearer to the signed blob-download host.
            response = requests.get(
                location, stream=True, timeout=(10, 60), allow_redirects=False
            )
            assert response.status_code == 200
        destination = self.output_directory / digest.removeprefix("sha256:")
        total = 0
        checksum = hashlib.sha256()
        try:
            with destination.open("wb") as output:
                for chunk in response.iter_content(chunk_size=1024 * 1024):
                    total += len(chunk)
                    assert total <= len(expected_body)
                    checksum.update(chunk)
                    output.write(chunk)
        finally:
            response.close()
        assert total == len(expected_body)
        assert "sha256:" + checksum.hexdigest() == digest

    def permission_checks(self):
        first, second = self.packages
        reader = self.registry_token("ReaderAuth", first, "pull")
        self.read_manifest("ReaderDigestPull", reader, first)
        second_reader = self.registry_token("SecondReaderAuth", second, "pull")
        self.read_manifest("SecondReaderDigestPull", second_reader, second)
        self.read_manifest("AnonymousPrivateImageDenied", None, first, (401, 403))
        self.read_manifest("ForeignPackageBearerDenied", reader, second, (401, 403))
        for digest, body in self.blobs.items():
            self.read_blob(first, reader, digest, body)
        self.registry(
            "ReaderCannotPublish",
            reader,
            "PUT",
            first,
            "manifests/denied",
            (401, 403),
            data=self.manifest_bytes,
            headers={"Content-Type": MANIFEST_TYPE},
        )
        self.report["downloadedImage"] = {
            "manifestDigest": self.manifest_digest,
            "verifiedBlobCount": len(self.blobs),
            "verifiedBytes": sum(map(len, self.blobs.values())),
            "guestImportExecuted": False,
        }

    def cleanup(self):
        removed = []
        for package in self.cleanup_candidates:
            assert package in self.packages and package.startswith(self.run_id + "-")
            self.api(
                package + "Cleanup",
                "DELETE",
                self.package_path(package),
                (204, 404),
            )
            self.api(
                package + "VerifyAbsent",
                "GET",
                self.package_path(package),
                (404,),
            )
            removed.append(package)
        self.report["cleanup"] = {
            "removedPackages": removed,
            "ownedPackagesRemaining": 0,
        }

    def run(self, preflight_only=False):
        succeeded = False
        protocol_started = False
        self.report["managementProtocolStatus"] = "NOT_RUN"
        self.report["p14Status"] = "BLOCKED_PENDING_REMAINING_P14_CHECKS"
        self.report["executionMode"] = "preflight" if preflight_only else "protocol"
        self.save()
        try:
            self.load_image()
            if not self.check_credentials():
                self.report["p14Status"] = "BLOCKED_MISSING_PACKAGE_AUTHORITY"
                return
            if preflight_only:
                self.report["preflightStatus"] = "PASS"
                return
            protocol_started = True
            for package in self.packages:
                self.publish(package)
            self.permission_checks()
            succeeded = True
        finally:
            try:
                self.cleanup()
            finally:
                if protocol_started:
                    self.report["managementProtocolStatus"] = (
                        "PASS" if succeeded else "FAIL"
                    )
                self.save()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--private-directory", type=pathlib.Path, required=True)
    parser.add_argument("--archive", type=pathlib.Path, required=True)
    parser.add_argument("--preflight-only", action="store_true")
    arguments = parser.parse_args()
    poc = GhcrPoc(arguments.private_directory, arguments.archive)
    poc.run(preflight_only=arguments.preflight_only)
    print(
        json.dumps(
            {
                "p14Status": poc.report["p14Status"],
                "managementProtocolStatus": poc.report["managementProtocolStatus"],
                "missingAuthority": poc.report.get("missingAuthority", []),
            }
        )
    )


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # noqa: BLE001 -- never emit credential-bearing HTTP exceptions.
        print(json.dumps({"errorType": type(error).__name__}))
        raise SystemExit(1)
