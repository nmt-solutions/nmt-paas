User direction on **2026-11-17**: reuse each provider's existing authorized key across compatible tasks, including the supplied admin credentials. Extra role-specific POC keys are unnecessary. This is now recorded in root `AGENTS.md`; additional App-key forms were stopped. The existing shared GitHub PAT has a reusable private management reference. No secret value was copied into the repository.

The agent reused that PAT immediately for **real GitHub source transport**, which passed:

- Identity, repository, `main` branch and pinned-commit reads: **200**.
- Invalid credential: **401**.
- Pinned source archive redirect/download: **302 → 200**, verified TLS and bounded download; **799,294 bytes**, **891 archive members** inspected without extraction.
- Commit: `e9a996db722158e1eabb81987f0821aaa46f871a`.
- Archive SHA-256: `c742e121d82810828b71bbcc5cf7be1b4a503a4fff17a930e0533c43efe52d65`.

The shared PAT remained in trusted management and was retained. No token or provider/repository configuration was created, revoked or changed. The credential-bearing archive URL was excluded from evidence; the downloaded source stays in private management storage.

Workspace evidence: `docs/poc/evidence/2026-11-16-actual-host/github-pat-source.json`. Reproducible diagnostic: `scripts/poc/actual-host/github_app_provider_test.py --use-existing-pat --private-directory <private-management-directory>`. Artifacts are not yet committed.

This is **PAT-compatible source transport PASS**, not App JWT/installation-token acceptance. Actual App-specific authentication, signed push, successful WorkOS sign-in and ingress remain unaccepted under P15. Any future credential request must identify an actual unavailable/incompatible provider operation; simulated role separation alone is insufficient. GHCR remains user-deferred; #34 and aggregate #27 remain open.
