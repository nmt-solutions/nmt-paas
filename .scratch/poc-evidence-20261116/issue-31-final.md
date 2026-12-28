Actual-host assessment — 2026-11-16, Codex agent. **Real build component passed; full P05 remains FAIL. Keep open.**

Rootless BuildKit 0.34.2 ran inside Kata 4.3.1 runtime-rs with the process sandbox retained and native snapshotter. Offline ordinary dependency-free FE/BE/TS fixtures built using Node 26.13.0. Real OCI output was imported and executed successfully in another Kata guest.

Manifest: `sha256:68d2018477354e023acb23414e204eac01636e70c3bf7483cafd2ef64bdf00f7`.

Cancellation during an actual solve fenced the VM within the 30-second allowance. No host Docker socket, shared registry credential or no-process-sandbox fallback was used. Trusted guest-only UID mapping/runtime-directory/mount bootstrap was necessary.

Remaining acceptance: scratch exposed 2,189,979,648 available bytes, so the exact 2,000,000,000-byte bound is not established. Freeze/retest the bootstrap/hardening configuration and page-safe workload RAM. Archive traversal rejection was a standalone extraction fixture. Real GHCR stays separately blocked; an isolated local registry did prove publication/digest/blob transport.

Evidence staged in the workspace: `scripts/poc/actual-host/` and `docs/poc/evidence/2026-11-16-actual-host/{package-build,build-cancellation,secrets-and-archives,local-registry}.json`. Report: `docs/poc/actual-host-poc-results-2026-11-16.md`. Files are not committed/pushed yet. Keep this issue and linear blockers open; #27 is not accepted.
