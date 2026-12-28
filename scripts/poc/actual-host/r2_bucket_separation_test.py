"""Prove separate private R2 buckets using only disposable owned fixtures."""

import argparse
import hashlib
import json
import os
import pathlib

import requests
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from r2_provider_test import EVIDENCE, R2Poc


class PrivateBucketsPoc(R2Poc):
    def __init__(self, private_directory):
        super().__init__(private_directory)
        self.api_token = self.credential("r2-settings-api-token")
        self.buckets = [self.run_id + "-artifacts", self.run_id + "-backups"]
        self.cleanup_candidates = []
        self.report_path = EVIDENCE / "r2-private-buckets.json"
        self.report.update(
            {
                "scope": "Two unique disposable buckets; existing bucket configuration and contents untouched",
                "buckets": self.buckets,
                "configurationApiMethods": ["GET"],
                "productionBucketSeparationValidated": False,
            }
        )

    def verify_private(self, bucket):
        configurations = {}
        for name, suffix in [
            ("managed", "domains/managed"),
            ("custom", "domains/custom"),
        ]:
            response = requests.get(
                f"https://api.cloudflare.com/client/v4/accounts/{self.account}/r2/buckets/{bucket}/{suffix}",
                headers={"Authorization": "Bearer " + self.api_token},
                timeout=(10, 20),
            )
            value = response.json()
            passed = response.status_code == 200 and value.get("success") is True
            self.report["cases"][f"{bucket}-{name}ConfigurationReadable"] = {
                "httpStatus": response.status_code,
                "passed": passed,
            }
            self.save()
            assert passed
            configurations[name] = value["result"]

        managed_enabled = configurations["managed"]["enabled"]
        custom_enabled = sum(
            item["enabled"] for item in configurations["custom"]["domains"]
        )
        private = managed_enabled is False and custom_enabled == 0
        self.report["cases"][f"{bucket}-Private"] = {
            "r2devEnabled": managed_enabled,
            "enabledCustomDomains": custom_enabled,
            "passed": private,
        }
        self.save()
        assert private

    def create_owned_buckets(self):
        for bucket in self.buckets:
            self.call(
                f"{bucket}-InitiallyAbsent",
                "head_bucket",
                bucket=bucket,
                expected=(404,),
            )
            # Persist intent before creation so an ambiguous response still gets
            # a bounded cleanup attempt. Never clean a pre-existing bucket.
            self.cleanup_candidates.append(bucket)
            self.report["cleanupCandidates"] = self.cleanup_candidates
            self.save()
            self.call(f"{bucket}-Create", "create_bucket", bucket=bucket)
            self.verify_private(bucket)

    def separation_checks(self):
        artifact_bucket, backup_bucket = self.buckets
        artifact_key = self.prefix + "artifact.bin"
        backup_key = self.prefix + "backup.enc"
        artifact = b"synthetic-private-artifact\n" * 1024
        plaintext = b"synthetic-private-backup\n" * 1024
        recovery_key = AESGCM.generate_key(bit_length=256)
        key_file = self.private_run / "separate-bucket-recovery-key"
        with key_file.open("xb") as stream:
            stream.write(recovery_key)
        nonce = os.urandom(12)
        encrypted = nonce + AESGCM(recovery_key).encrypt(
            nonce, plaintext, self.run_id.encode()
        )

        for bucket, key, body in [
            (artifact_bucket, artifact_key, artifact),
            (backup_bucket, backup_key, encrypted),
        ]:
            self.call(
                f"{bucket}-Put",
                "put_object",
                bucket=bucket,
                Key=key,
                Body=body,
            )

        artifact_reader = self.temporary_client(self.prefix, bucket=artifact_bucket)
        backup_reader = self.temporary_client(self.prefix, bucket=backup_bucket)
        for name, bucket, key, body, client in [
            (
                "artifactCredentialRead",
                artifact_bucket,
                artifact_key,
                artifact,
                artifact_reader,
            ),
            (
                "backupCredentialRead",
                backup_bucket,
                backup_key,
                encrypted,
                backup_reader,
            ),
        ]:
            downloaded = self.download(
                name, key, len(body), client=client, bucket=bucket
            )
            assert hashlib.sha256(downloaded).digest() == hashlib.sha256(body).digest()
            if bucket == backup_bucket:
                restored = AESGCM(key_file.read_bytes()).decrypt(
                    downloaded[:12], downloaded[12:], self.run_id.encode()
                )
                assert restored == plaintext

        self.call(
            "artifactCredentialCannotReadBackupBucket",
            "get_object",
            client=artifact_reader,
            bucket=backup_bucket,
            Key=backup_key,
            expected=(403,),
        )
        self.call(
            "backupCredentialCannotReadArtifactBucket",
            "get_object",
            client=backup_reader,
            bucket=artifact_bucket,
            Key=artifact_key,
            expected=(403,),
        )
        self.report["backupCustody"] = {
            "restoredSha256": hashlib.sha256(plaintext).hexdigest(),
            "keyOutsideR2AndRepository": True,
        }
        self.report["disposableBucketSeparationValidated"] = True

    def cleanup_owned_buckets(self):
        for bucket in self.cleanup_candidates:
            assert bucket in self.buckets and bucket.startswith(self.run_id + "-")
            result = self.call(
                f"{bucket}-CleanupInventory",
                "list_objects_v2",
                bucket=bucket,
                MaxKeys=20,
                expected=(200, 404),
            )
            if result["ResponseMetadata"]["HTTPStatusCode"] == 404:
                continue
            assert not result.get("IsTruncated")
            for item in result.get("Contents", []):
                assert item["Key"].startswith(self.prefix)
                self.call(
                    f"{bucket}-DeleteObject",
                    "delete_object",
                    bucket=bucket,
                    Key=item["Key"],
                    expected=(204,),
                )
            self.call(
                f"{bucket}-DeleteBucket",
                "delete_bucket",
                bucket=bucket,
                expected=(204,),
            )
            self.call(
                f"{bucket}-VerifyAbsent",
                "head_bucket",
                bucket=bucket,
                expected=(404,),
            )
        self.report["cleanup"] = {
            "ownedBucketsRemaining": 0,
            "ownedObjectsRemaining": 0,
            "recoveryKeyRetainedPrivately": True,
        }

    def run(self):
        self.save()
        succeeded = False
        try:
            self.create_owned_buckets()
            self.separation_checks()
            succeeded = True
        finally:
            self.cleanup_owned_buckets()
            self.report["privateBucketsStatus"] = "PASS" if succeeded else "FAIL"
            self.save()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--private-directory", type=pathlib.Path, required=True)
    arguments = parser.parse_args()
    PrivateBucketsPoc(arguments.private_directory).run()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # noqa: BLE001 -- SDK exceptions can contain credentials.
        print(json.dumps({"errorType": type(error).__name__}))
        raise SystemExit(1)
