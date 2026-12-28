import hashlib
import json
import pathlib

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
raw = ROOT / "maas-lab/verified-wiped-target.raw"
assert (ROOT / "OWNED_BY_NMT_POC").is_file() and raw.is_file() and not raw.is_symlink()
digest = hashlib.sha256()
nonzero_chunks = []
canary_found = False
read_bytes = 0
nonzero_bytes = 0
with raw.open("rb") as stream:
    while chunk := stream.read(8 * 1024**2):
        digest.update(chunk)
        count = len(chunk) - chunk.count(0)
        if count:
            nonzero_chunks.append({"offset": read_bytes, "nonzeroBytes": count})
        nonzero_bytes += count
        canary_found = (
            canary_found or b"NMT_POC_DISPOSABLE_DISK_CANARY_20261116" in chunk
        )
        read_bytes += len(chunk)
report = {
    "logicalDiskBytesRead": read_bytes,
    "sha256": digest.hexdigest(),
    "nonzeroBytes": nonzero_bytes,
    "nonzeroChunks": nonzero_chunks[:20],
    "nonzeroChunkCount": len(nonzero_chunks),
    "syntheticCanaryPresent": canary_found,
}
with raw.open("rb") as stream:
    report["firstSectorHex"] = stream.read(512).hex()
(ROOT / "evidence/maas-wipe-diagnosis.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
