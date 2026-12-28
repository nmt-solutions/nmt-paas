"""Honor the user's DNS/HTTPS deferral before credentials or network access."""

import json
import pathlib


def require_dns_poc_enabled():
    root = pathlib.Path(__file__).resolve().parents[3]
    matrix_path = (
        root / "docs/poc/evidence/2026-11-16-actual-host/provider-access-matrix.json"
    )
    matrix = json.loads(matrix_path.read_text(encoding="utf-8"))
    entry = next(
        item
        for item in matrix["providers"]
        if item["provider"] == "Ingress / DNS / HTTPS"
    )
    if entry.get("userDeferred", False):
        print(
            json.dumps(
                {
                    "provider": "DNS/HTTPS",
                    "status": "BLOCKED",
                    "userDeferred": True,
                    "reason": "Explicit user resume is required before DNS tests or permission requests",
                }
            )
        )
        raise SystemExit(2)
