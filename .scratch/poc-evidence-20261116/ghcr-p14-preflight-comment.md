P14 remains **BLOCKED**, with the credential blocker narrowed to one scope on the already-supplied token.

The user selected reuse of a single existing management PAT; extra reader/cleanup token requests were stopped. The supplied token successfully authenticated and read `nmt-solutions` package metadata (HTTP 200). Its advertised package scope is `write:packages`, without `delete:packages`. This is different from the earlier `gh` login that lacked package scopes and returned 403.

GitHub requires `read:packages` plus `delete:packages` for package deletion; write includes package reads. The smallest missing input is enabling **delete:packages on this same PAT**. No replacement value or three-token setup is required. [Official package API requirements](https://docs.github.com/en/rest/packages/packages).

The agent verified the previously built synthetic OCI manifest/blob hashes locally. A random package name was verified absent (GET 404) before an exact-name DELETE probe (404). That response does not prove deletion authority on a real package. No cloud image/package was created, and no unrelated package was touched.

Workspace evidence: `docs/poc/evidence/2026-11-16-actual-host/ghcr-access-probe.json` and `ghcr-provider.json`. Run-specific source: `scripts/poc/actual-host/ghcr_provider_test.py --preflight-only --private-directory <private-management-directory> --archive <known-synthetic-OCI-archive>`; credentials stay in private secure files. These workspace artifacts are not yet committed.

The actual publication/pull/negative/cleanup path is prepared but unexecuted. Actual guest import, test-access revocation and independent publisher/GC authority remain unaccepted. One broad parent token does not establish separate principals; the shared management PAT will not be revoked as a disposable credential. The agent owns those remaining tests after the scope change. P14, #34 and aggregate #27 remain open; P10/R2 remains PASS.
