"""Check secure-field PEM formatting with an ephemeral synthetic RSA key."""

import datetime
import json
import pathlib
import runpy

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

root = pathlib.Path(__file__).resolve().parents[2]
module = runpy.run_path(
    str(root / "scripts/poc/actual-host/github_app_provider_test.py")
)
load_key = module["load_private_key"]
synthetic = rsa.generate_private_key(public_exponent=65537, key_size=2048)
expected_public = synthetic.public_key().public_numbers()
cases = []
for key_format in [
    serialization.PrivateFormat.TraditionalOpenSSL,
    serialization.PrivateFormat.PKCS8,
]:
    pem = synthetic.private_bytes(
        serialization.Encoding.PEM, key_format, serialization.NoEncryption()
    ).decode()
    for name, value in [
        ("original", pem),
        ("escaped", pem.replace("\n", "\\n")),
        ("flattened", pem.replace("\n", " ")),
    ]:
        loaded = load_key(value)
        assert loaded.public_key().public_numbers() == expected_public
        message = b"synthetic-key-format-check"
        signed = loaded.sign(message, padding.PKCS1v15(), hashes.SHA256())
        synthetic.public_key().verify(
            signed, message, padding.PKCS1v15(), hashes.SHA256()
        )
        cases.append({"format": str(key_format), "input": name, "passed": True})

rejected = 0
for malformed in [
    "",
    "not-a-private-key",
    "-----BEGIN PRIVATE KEY-----!-----END PRIVATE KEY-----",
]:
    try:
        load_key(malformed)
    except (AssertionError, ValueError):
        rejected += 1
assert rejected == 3
report = {
    "checkedAt": datetime.datetime.now(datetime.UTC).isoformat(),
    "scope": "Offline generated-key parsing/signature fixture; not real GitHub authentication",
    "realAppAuthenticationVerified": False,
    "cases": cases,
    "malformedInputsRejected": rejected,
    "syntheticPrivateKeyStoredOrPrinted": False,
}
destination = (
    root / "docs/poc/evidence/2026-11-16-actual-host/github-app-key-input-fixture.json"
)
destination.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
print(
    json.dumps({"inputFormsVerified": len(cases), "malformedInputsRejected": rejected})
)
