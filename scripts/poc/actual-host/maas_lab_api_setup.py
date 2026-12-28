import json
import pathlib
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
BASE = "http://172.31.244.2:5240/MAAS/api/2.0/"
consumer, token, secret = (
    (ROOT / "secrets/maas-lab.apikey").read_text().strip().split(":")
)


def api(path, method="GET", values=None):
    data = None
    if values is not None:
        data = urllib.parse.urlencode(values, doseq=True).encode()
    fields = {
        "oauth_version": "1.0",
        "oauth_signature_method": "PLAINTEXT",
        "oauth_consumer_key": consumer,
        "oauth_token": token,
        "oauth_signature": "&" + secret,
        "oauth_nonce": uuid.uuid4().hex,
        "oauth_timestamp": str(int(time.time())),
    }
    authorization = "OAuth " + ", ".join(
        key + '="' + urllib.parse.quote(value, safe="") + '"'
        for key, value in fields.items()
    )
    request = urllib.request.Request(
        BASE + path, data=data, method=method, headers={"Authorization": authorization}
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            body = response.read()
            try:
                value = json.loads(body) if body else None
            except json.JSONDecodeError:
                value = body.decode()
            return response.status, value
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()[-2000:]


if __name__ == "__main__":
    (ROOT / "maas-lab/maas_api.py").write_text(pathlib.Path(__file__).read_text())
    report = {"apiUrl": BASE, "cases": {}}
    for name, path in [
        ("version", "version/"),
        ("racks", "rackcontrollers/"),
        ("subnets", "subnets/"),
        ("bootSources", "boot-sources/"),
        ("images", "boot-resources/"),
        ("machines", "machines/"),
    ]:
        status, body = api(path)
        report["cases"][name] = {"httpStatus": status, "value": body}
    (ROOT / "evidence/maas-api-inventory.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )
    print(
        json.dumps({name: case["httpStatus"] for name, case in report["cases"].items()})
    )
