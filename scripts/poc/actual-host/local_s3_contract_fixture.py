"""SDK interception fixture only; this never connects to Cloudflare R2."""

import hashlib
import json
import os
import pathlib

import boto3
from botocore.exceptions import ClientError
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from moto import mock_aws

report = {
    "fixture": "Moto 5.1.16 in-process S3 SDK interception",
    "realR2Passed": False,
    "providerAuthorizationPrivacyTlsNotTested": True,
    "cases": {},
}
with mock_aws():
    client = boto3.client(
        "s3",
        region_name="us-east-1",
        aws_access_key_id="synthetic-fixture-access-id",
        aws_secret_access_key="synthetic-fixture-secret-not-a-provider-credential",
    )
    bucket = "nmt-poc-contract-fixture"
    client.create_bucket(Bucket=bucket)
    plaintext = b"synthetic-backup-record\n" * 1024
    key = AESGCM.generate_key(bit_length=256)
    nonce = os.urandom(12)
    encrypted = AESGCM(key).encrypt(nonce, plaintext, b"owned-backup-fixture")
    client.put_object(Bucket=bucket, Key="backups/encrypted", Body=encrypted)
    result = client.get_object(Bucket=bucket, Key="backups/encrypted")["Body"].read()
    assert hashlib.sha256(result).digest() == hashlib.sha256(encrypted).digest()
    assert AESGCM(key).decrypt(nonce, result, b"owned-backup-fixture") == plaintext
    try:
        AESGCM(AESGCM.generate_key(bit_length=256)).decrypt(
            nonce, result, b"owned-backup-fixture"
        )
        raise AssertionError("Wrong recovery key accepted")
    except InvalidTag:
        report["cases"]["wrongKeyRejected"] = True
    assert client.head_object(Bucket=bucket, Key="backups/encrypted")[
        "ContentLength"
    ] == len(encrypted)
    bounded = client.get_object(
        Bucket=bucket, Key="backups/encrypted", Range="bytes=0-63"
    )["Body"].read()
    assert bounded == encrypted[:64]
    report["cases"]["putGetHeadRangeEncryptedRestore"] = True

    upload = client.create_multipart_upload(Bucket=bucket, Key="artifacts/multipart")[
        "UploadId"
    ]
    first = b"fixture-part-one" * (400000)
    second = b"final-fixture-part"
    parts = []
    for number, body in enumerate([first, second], start=1):
        response = client.upload_part(
            Bucket=bucket,
            Key="artifacts/multipart",
            UploadId=upload,
            PartNumber=number,
            Body=body,
        )
        parts.append({"PartNumber": number, "ETag": response["ETag"]})
    try:
        client.complete_multipart_upload(
            Bucket=bucket,
            Key="artifacts/multipart",
            UploadId=upload,
            MultipartUpload={"Parts": [{"PartNumber": 1, "ETag": "invalid-etag"}]},
        )
        raise AssertionError("Invalid part accepted")
    except ClientError as error:
        assert error.response["Error"]["Code"] == "InvalidPart"
    client.complete_multipart_upload(
        Bucket=bucket,
        Key="artifacts/multipart",
        UploadId=upload,
        MultipartUpload={"Parts": parts},
    )
    body = client.get_object(Bucket=bucket, Key="artifacts/multipart")["Body"].read()
    assert hashlib.sha256(body).digest() == hashlib.sha256(first + second).digest()
    report["cases"]["multipartCompleteAndInvalidPart"] = True

    upload = client.create_multipart_upload(Bucket=bucket, Key="artifacts/aborted")[
        "UploadId"
    ]
    client.upload_part(
        Bucket=bucket,
        Key="artifacts/aborted",
        UploadId=upload,
        PartNumber=1,
        Body=b"bounded-part",
    )
    client.abort_multipart_upload(
        Bucket=bucket, Key="artifacts/aborted", UploadId=upload
    )
    assert not client.list_multipart_uploads(Bucket=bucket).get("Uploads")
    report["cases"]["multipartAbortAndList"] = True
    assert len(client.list_objects_v2(Bucket=bucket)["Contents"]) == 2
    for object_key in ["backups/encrypted", "artifacts/multipart"]:
        client.delete_object(Bucket=bucket, Key=object_key)
    try:
        client.get_object(Bucket=bucket, Key="backups/encrypted")
        raise AssertionError("Deleted object returned")
    except ClientError as error:
        assert error.response["Error"]["Code"] == "NoSuchKey"
    assert client.list_objects_v2(Bucket=bucket)["KeyCount"] == 0
    client.delete_bucket(Bucket=bucket)
    report["cases"]["listDeleteAndMissingObject"] = True
report["cleanup"] = (
    "All fixture objects/uploads/bucket deleted; mock backend closed; no provider resources created"
)
destination = (
    pathlib.Path(__file__).resolve().parents[3]
    / "docs/poc/evidence/2026-11-16-actual-host/local-s3-contract-fixture.json"
)
destination.write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report))
