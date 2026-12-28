"""Apply the approved host pin without changing historical raw POC evidence."""

import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[2]


def replace_text(relative, old, new):
    path = ROOT / relative
    source = path.read_text(encoding="utf-8")
    assert old in source, relative
    path.write_text(source.replace(old, new, 1), encoding="utf-8")


replace_text(
    "docs/platform-runtime-and-limits.md",
    "Ubuntu 24.04 LTS, x86_64 Linux, KVM, cgroup v2",
    "Ubuntu 26.04.1 LTS / kernel 7.0.0-43-generic, x86_64, KVM, cgroup v2",
)
replace_text(
    "docs/poc/actual-host-poc-results-2026-11-16.md",
    "selected workload-host baseline is Ubuntu 24.04; testing on this Ubuntu 26 host\ndoes not revise that decision.",
    "user accepted the already-tested Ubuntu 26.04.1 LTS x86_64 / kernel\n7.0.0-43-generic baseline on 2026-11-16 (host-baseline revision 2026-11-16.1).\nP01 now passes; no Ubuntu 24.04 retest is required. The separate resource/profile\nfailures still prevent aggregate acceptance.",
)
path = ROOT / "docs/poc/actual-host-poc-results-2026-11-16.md"
lines = path.read_text(encoding="utf-8").splitlines()
for index, line in enumerate(lines):
    columns = line.split("|")
    if len(columns) > 3 and columns[1].strip() == "P01":
        lines[index] = (
            "| P01 | PASS | User accepted Ubuntu 26.04.1 / 7.0.0-43-generic; existing real KVM/Kata boot evidence passes. |"
        )
path.write_text("\n".join(lines) + "\n", encoding="utf-8")
replace_text(
    "docs/poc/actual-host-poc-results-2026-11-16.md",
    "exact app/build storage enforcement, baseline retest, available provider tests,",
    "exact app/build storage enforcement, OS/kernel/runtime update retests, available provider tests,",
)

# Preserve earlier inventory comparisons as historical observations.
replace_text(
    "docs/poc/actual-host-preflight-2026-11-16.md",
    "The [selected Linux contract](../platform-postgresql-and-linux.md) specifies\n**Ubuntu 24.04 LTS x86_64**.",
    "At this preflight, the [Linux contract](../platform-postgresql-and-linux.md)\nspecified **Ubuntu 24.04 LTS x86_64**.",
)
replace_text(
    "docs/poc/actual-host-preflight-2026-11-16.md",
    "selected baseline. No OS replacement or baseline change was performed.",
    "then-selected baseline. No OS replacement or baseline change was performed\nduring this read-only preflight. Later on 2026-11-16, the user accepted the\ntested Ubuntu 26.04.1/kernel 7.0.0-43-generic baseline and P01 boot evidence;\nsee the [current POC results](actual-host-poc-results-2026-11-16.md).",
)
replace_text(
    "docs/poc/raspberry-pi-4-preflight.md",
    "The approved production baseline remains Ubuntu 24.04 LTS x86_64; results on this",
    "At this preflight, the approved baseline was Ubuntu 24.04 LTS x86_64; results on this",
)
replace_text(
    "docs/poc/raspberry-pi-4-preflight.md",
    "Checked: **2026-11-10**, approximately **13:45 UTC**.",
    "Checked: **2026-11-10**, approximately **13:45 UTC**.\nLater host-baseline decision: the user accepted the tested Ubuntu 26.04.1 LTS\nx86_64/kernel 7.0.0-43-generic host on 2026-11-16; see the\n[actual-host results](actual-host-poc-results-2026-11-16.md). This Pi inventory\nremains a historical ARM-host inspection.",
)

for number in [27, 28, 29]:
    snapshot = ROOT / f".scratch/poc-evidence-20261116/issue-{number}-current.json"
    content = snapshot.read_bytes()
    encoding = "utf-16" if content.startswith(b"\xff\xfe") else "utf-8-sig"
    body = json.loads(content.decode(encoding))["body"]
    if number == 27:
        old = "Use Ubuntu 24.04 LTS x86_64 with a patched supported kernel;"
        assert body.count(old) == 1
        body = body.replace(
            old,
            "Use the accepted Ubuntu 26.04.1 LTS x86_64 / kernel 7.0.0-43-generic baseline (host-baseline revision 2026-11-16.1); the user accepts the existing real boot evidence and requires no Ubuntu 24.04 retest;",
        )
        for poc, title in [
            ("P00", "Sample-host inventory and authorized test scope"),
            ("P01", "Real Linux/KVM and pinned bundle"),
        ]:
            body = body.replace(
                f"- [ ] **{poc} — {title}**", f"- [x] **{poc} — {title}**"
            )
    elif number == 28:
        old = "Pin Ubuntu 24.04 LTS x86_64 Linux/KVM/cgroup v2,"
        assert body.count(old) == 1
        body = body.replace(
            old,
            "Pin the user-accepted Ubuntu 26.04.1 LTS x86_64 / kernel 7.0.0-43-generic baseline (host-baseline revision 2026-11-16.1), Linux/KVM/cgroup v2,",
        )
    else:
        assert body.count("- [ ]") == 4
        body = body.replace("- [ ]", "- [x]")
    destination = (
        ROOT / f".scratch/poc-evidence-20261116/issue-{number}-baseline-body.md"
    )
    destination.write_text(body, encoding="utf-8")

print(
    json.dumps(
        {"hostBaselineRevision": "2026-11-16.1", "preparedIssueUpdates": [27, 28, 29]}
    )
)
