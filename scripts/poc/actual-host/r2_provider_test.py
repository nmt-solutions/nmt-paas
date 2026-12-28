"""Bounded real R2 checks; credentials and recovery keys stay in management."""

import argparse
import base64
import datetime
import hashlib
import hmac
import json
import os
import pathlib
import time
import urllib.parse
import uuid

import boto3
from botocore import UNSIGNED
from botocore.config import Config
from botocore.exceptions import ClientError
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ROOT = pathlib.Path(__file__).resolve().parents[3]
EVIDENCE = ROOT / "docs/poc/evidence/2026-11-16-actual-host"


def encode_url(value):
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode()


def content_md5(value):
    # MD5 is the S3 wire check; SHA-256 and AES-GCM verify retained content.
    return base64.b64encode(hashlib.md5(value, usedforsecurity=False).digest()).decode()


class R2Poc:
    def __init__(self, private_directory):
        self.private_directory = private_directory
        self.references = json.loads(
            (private_directory / "provider-secret-refs.json").read_text(
                encoding="utf-8"
            )
        )
        settings = json.loads(
            (private_directory / "provider-settings.json").read_text(encoding="utf-8")
        )
        self.account = settings["r2AccountId"]
        self.bucket = settings["r2Bucket"]
        self.endpoint = f"https://{self.account}.r2.cloudflarestorage.com"
        self.access_id = self.credential("r2-access-key-id")
        self.secret = self.credential("r2-secret-access-key")
        self.client = self.make_client(self.secret)
        self.run_id = "nmt-poc-" + uuid.uuid4().hex
        self.prefix = self.run_id + "/"
        self.private_run = private_directory / self.run_id
        self.private_run.mkdir(mode=0o700)
        self.report_path = EVIDENCE / "r2-provider.json"
        self.report = {
            "checkedAt": datetime.datetime.now(datetime.UTC).isoformat(),
            "runId": self.run_id,
            "bucket": self.bucket,
            "ownedPrefix": self.prefix,
            "target": "real Cloudflare R2 via TLS-verified management client",
            "scope": "Owned synthetic artifact/backup prefixes in the supplied existing bucket; no bucket settings changed",
            "parentCredentialsDeliveredToGuests": False,
            "productionBucketSeparationValidated": False,
            "cases": {},
        }

    def credential(self, name):
        return (
            pathlib.Path(self.references[name]["file"])
            .read_text(encoding="utf-8")
            .strip()
        )

    def make_client(self, secret, session_token=None, unsigned=False):
        configuration = Config(
            signature_version=UNSIGNED if unsigned else "s3v4",
            connect_timeout=10,
            read_timeout=20,
            retries={"total_max_attempts": 1},
            s3={"addressing_style": "path"},
            request_checksum_calculation="when_required",
            response_checksum_validation="when_required",
        )
        return boto3.client(
            "s3",
            endpoint_url=self.endpoint,
            region_name="auto",
            aws_access_key_id=self.access_id,
            aws_secret_access_key=secret,
            aws_session_token=session_token,
            config=configuration,
        )

    def save(self):
        self.report_path.write_text(
            json.dumps(self.report, indent=2) + "\n", encoding="utf-8"
        )

    def call(
        self, name, operation, client=None, expected=(200,), bucket=None, **values
    ):
        selected = client or self.client
        selected_bucket = bucket or self.bucket
        try:
            response = getattr(selected, operation)(Bucket=selected_bucket, **values)
            status = response["ResponseMetadata"]["HTTPStatusCode"]
            code = None
        except ClientError as error:
            response = error.response
            status = response["ResponseMetadata"]["HTTPStatusCode"]
            code = response["Error"]["Code"]
        self.report["cases"][name] = {
            "httpStatus": status,
            "code": code,
            "expected": list(expected),
            "passed": status in expected,
        }
        self.save()
        print(
            json.dumps(
                {"case": name, "httpStatus": status, "passed": status in expected}
            ),
            flush=True,
        )
        assert status in expected, name
        return response

    def download(self, name, key, expected_bytes, client=None, **values):
        expected = (206,) if "Range" in values else (200,)
        result = self.call(
            name, "get_object", client=client, expected=expected, Key=key, **values
        )
        assert result["ContentLength"] == expected_bytes
        try:
            body = result["Body"].read(expected_bytes + 1)
        finally:
            result["Body"].close()
        assert len(body) == expected_bytes
        return body

    def temporary_client(self, permitted_prefix, bucket=None):
        now = int(time.time())
        claims = {
            "bucket": bucket or self.bucket,
            "actions": ["GetObject", "HeadObject"],
            "paths": {"prefixPaths": [permitted_prefix], "objectPaths": []},
            "sub": self.account,
            "iss": self.access_id,
            "aud": urllib.parse.urlparse(self.endpoint).hostname,
            "iat": now,
            "exp": now + 300,
        }
        header = encode_url(
            json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode()
        )
        payload = encode_url(json.dumps(claims, separators=(",", ":")).encode())
        unsigned = header + "." + payload
        signature = encode_url(
            hmac.new(self.secret.encode(), unsigned.encode(), hashlib.sha256).digest()
        )
        signed = unsigned + "." + signature
        derived_secret = hashlib.sha256(signed.encode()).hexdigest()
        session_token = base64.b64encode(("jwt/" + signed).encode()).decode()
        return self.make_client(derived_secret, session_token)

    def object_and_backup_checks(self):
        initial = self.call(
            "ownedPrefixInitiallyEmpty",
            "list_objects_v2",
            Prefix=self.prefix,
            MaxKeys=20,
        )
        assert not initial.get("Contents")
        artifact = self.prefix + "artifacts/source.bin"
        data = b"synthetic-r2-artifact\n" * 16384
        self.call(
            "putArtifact",
            "put_object",
            Key=artifact,
            Body=data,
            ContentMD5=content_md5(data),
        )
        assert self.download("getArtifact", artifact, len(data)) == data
        metadata = self.call("headArtifact", "head_object", Key=artifact)
        assert metadata["ContentLength"] == len(data)
        assert (
            self.download("boundedRangeRead", artifact, 64, Range="bytes=32-95")
            == data[32:96]
        )
        self.report["artifactSha256"] = hashlib.sha256(data).hexdigest()
        anonymous = self.make_client("synthetic-anonymous", unsigned=True)
        denied = self.call(
            "anonymousArtifactDenied",
            "get_object",
            client=anonymous,
            Key=artifact,
            expected=(400, 403),
        )
        if denied["ResponseMetadata"]["HTTPStatusCode"] == 400:
            assert denied["Error"]["Code"] == "InvalidArgument"
            assert "Authorization" in denied["Error"]["Message"]
        self.report["cases"]["anonymousArtifactDenied"]["denialReason"] = (
            "Authorization required on S3 endpoint; public-domain privacy checked separately"
        )
        bad = self.call(
            "badContentMd5Rejected",
            "put_object",
            Key=self.prefix + "artifacts/bad.bin",
            Body=data,
            ContentMD5=content_md5(b"different"),
            expected=(400,),
        )
        assert bad["Error"]["Code"] in ["BadDigest", "InvalidDigest"]

        plaintext = b"synthetic-postgresql-backup-record\n" * 32768
        aad = self.run_id.encode()
        encrypted_keys = []
        for version in [1, 2]:
            key = AESGCM.generate_key(bit_length=256)
            key_file = self.private_run / f"recovery-key-v{version}"
            with key_file.open("xb") as stream:
                stream.write(key)
            nonce = os.urandom(12)
            encrypted = nonce + AESGCM(key).encrypt(nonce, plaintext, aad)
            object_key = self.prefix + f"backups/encrypted-v{version}.bin"
            self.call(
                f"putEncryptedBackupV{version}",
                "put_object",
                Key=object_key,
                Body=encrypted,
            )
            downloaded = self.download(
                f"getEncryptedBackupV{version}", object_key, len(encrypted)
            )
            assert (
                hashlib.sha256(downloaded).digest()
                == hashlib.sha256(encrypted).digest()
            )
            assert (
                AESGCM(key_file.read_bytes()).decrypt(
                    downloaded[:12], downloaded[12:], aad
                )
                == plaintext
            )
            try:
                AESGCM(AESGCM.generate_key(bit_length=256)).decrypt(
                    downloaded[:12], downloaded[12:], aad
                )
                raise AssertionError("Wrong recovery key accepted")
            except InvalidTag:
                self.report["cases"][f"wrongRecoveryKeyV{version}Denied"] = {
                    "passed": True
                }
            encrypted_keys.append(object_key)
        self.report["backupCustody"] = {
            "versionsRestored": 2,
            "plaintextSha256": hashlib.sha256(plaintext).hexdigest(),
            "keysOutsideR2AndRepository": True,
        }

        scoped = self.temporary_client(self.prefix + "artifacts/")
        assert (
            self.download(
                "temporaryCredentialAllowedArtifact", artifact, len(data), client=scoped
            )
            == data
        )
        self.call(
            "artifactCredentialCannotReadBackup",
            "get_object",
            client=scoped,
            Key=encrypted_keys[0],
            expected=(403,),
        )
        self.call(
            "readOnlyCredentialCannotWrite",
            "put_object",
            client=scoped,
            Key=self.prefix + "artifacts/denied.bin",
            Body=b"denied",
            expected=(403,),
        )
        foreign = self.temporary_client(self.prefix + "foreign/")
        self.call(
            "foreignScopedCredentialDenied",
            "get_object",
            client=foreign,
            Key=artifact,
            expected=(403,),
        )
        listing = self.call(
            "listOwnedObjects", "list_objects_v2", Prefix=self.prefix, MaxKeys=20
        )
        assert len(listing.get("Contents", [])) == 3

    def multipart_checks(self):
        key = self.prefix + "artifacts/multipart.bin"
        result = self.call("createMultipart", "create_multipart_upload", Key=key)
        upload = result["UploadId"]
        first = b"multipart-fixture\n" * 350000
        last = b"final-part"
        parts = []
        for number, body in enumerate([first, last], start=1):
            result = self.call(
                f"uploadPart{number}",
                "upload_part",
                Key=key,
                UploadId=upload,
                PartNumber=number,
                Body=body,
                ContentMD5=content_md5(body),
            )
            parts.append({"PartNumber": number, "ETag": result["ETag"]})
        self.call(
            "invalidMultipartCompletionRejected",
            "complete_multipart_upload",
            Key=key,
            UploadId=upload,
            MultipartUpload={
                "Parts": [
                    {"PartNumber": 1, "ETag": '"00000000000000000000000000000000"'}
                ]
            },
            expected=(400,),
        )
        self.call(
            "completeMultipart",
            "complete_multipart_upload",
            Key=key,
            UploadId=upload,
            MultipartUpload={"Parts": parts},
        )
        actual = self.download("getMultipart", key, len(first) + len(last))
        assert hashlib.sha256(actual).digest() == hashlib.sha256(first + last).digest()
        result = self.call(
            "createAbandonedMultipart",
            "create_multipart_upload",
            Key=self.prefix + "artifacts/aborted.bin",
        )
        abandoned = result["UploadId"]
        self.call(
            "uploadAbandonedPart",
            "upload_part",
            Key=self.prefix + "artifacts/aborted.bin",
            UploadId=abandoned,
            PartNumber=1,
            Body=b"temporary-part",
        )
        self.call(
            "abortMultipart",
            "abort_multipart_upload",
            Key=self.prefix + "artifacts/aborted.bin",
            UploadId=abandoned,
            expected=(204,),
        )
        self.call(
            "abortedMultipartObjectAbsent",
            "head_object",
            Key=self.prefix + "artifacts/aborted.bin",
            expected=(404,),
        )

    def cleanup(self):
        uploads = self.call(
            "listRemainingMultipart",
            "list_multipart_uploads",
            Prefix=self.prefix,
            MaxUploads=20,
        )
        assert not uploads.get("IsTruncated")
        for item in uploads.get("Uploads", []):
            assert item["Key"].startswith(self.prefix)
            self.call(
                "cleanupIncompleteMultipart",
                "abort_multipart_upload",
                Key=item["Key"],
                UploadId=item["UploadId"],
                expected=(204,),
            )
        objects = self.call(
            "listCleanupObjects", "list_objects_v2", Prefix=self.prefix, MaxKeys=20
        )
        assert not objects.get("IsTruncated")
        for item in objects.get("Contents", []):
            assert item["Key"].startswith(self.prefix)
            self.call(
                "deleteOwnedObject-" + item["Key"].removeprefix(self.prefix),
                "delete_object",
                Key=item["Key"],
                expected=(204,),
            )
        objects = self.call(
            "verifyPrefixEmpty", "list_objects_v2", Prefix=self.prefix, MaxKeys=20
        )
        uploads = self.call(
            "verifyNoMultipartRemains",
            "list_multipart_uploads",
            Prefix=self.prefix,
            MaxUploads=20,
        )
        assert not objects.get("Contents") and not uploads.get("Uploads")
        self.report["cleanup"] = {
            "ownedObjectsRemaining": 0,
            "ownedMultipartRemaining": 0,
            "recoveryKeysRetainedPrivately": True,
        }

    def run(self):
        self.save()
        succeeded = False
        try:
            self.object_and_backup_checks()
            self.multipart_checks()
            succeeded = True
        finally:
            self.cleanup()
            self.report["objectProtocolStatus"] = "PASS" if succeeded else "FAIL"
            self.report["assessmentScope"] = (
                "Object protocol only; see poc-status.json for P10 including private-bucket evidence"
            )
            self.save()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--private-directory", type=pathlib.Path, required=True)
    arguments = parser.parse_args()
    R2Poc(arguments.private_directory).run()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # noqa: BLE001 -- never print credential-bearing SDK exception contents.
        print(json.dumps({"errorType": type(error).__name__}))
        raise SystemExit(1)
