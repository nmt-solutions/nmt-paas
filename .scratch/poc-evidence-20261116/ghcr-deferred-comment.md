User decision on **2026-11-17**: **leave GHCR/P14 blocked for now**.

GHCR retries and scope-change requests are stopped until the user resumes that integration. No GHCR POC package/image was created. The prior missing `delete:packages` finding remains recorded as historical evidence. The selected shared management PAT is retained for already-authorized read-only GitHub metadata work; no additional PAT is requested.

The next integration step is **P15 / GitHub App source authentication**. The existing management PAT successfully read organization App-installation metadata (200). This does not prove App authentication or absence of an installation for the supplied client. One secure form is open for the existing App's PEM signing key. The supplied client ID suffices as JWT issuer; no extra numeric App ID is needed.

Prepared run-specific source: `scripts/poc/actual-host/github_app_provider_test.py`. It will test App JWT authentication, exact-repository read tokens, a pinned source archive, a denied contents request and revocation of only its own newly created installation tokens. That actual App protocol path has not run yet. Offline PEM-format fixtures are explicitly local checks, not a real provider PASS.

P14/P15, #34 and aggregate #27 remain open; P10/R2 remains PASS. Workspace assessment/provider matrix record the deferral and current missing input. Artifacts are not yet committed.
