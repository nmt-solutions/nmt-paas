Actual-host provider assessment — 2026-11-16, Codex agent. **P10/P14/P15/P17 remain BLOCKED; needs-info for the specific secure inputs below.**

WorkOS: the securely supplied API key authenticated actual API calls; an owned disposable user was created, wrong password was denied, and correct password required real email verification. Verification email was requested, but no secure code arrived. No auth bypass counts as success. The owned unverified test user is retained for continuation; existing users were not modified. Full hosted/browser/origin acceptance remains.

GitHub App: the supplied Iv... value is its client ID. Existing gh repo access is not App JWT/installation-token proof. Need App private key and webhook secret through separate secure forms, plus authorized test delivery/domain configuration. GHCR: existing credential lacked read:packages; local isolated registry push/digest/blob transport passed, while actual private publication/foreign denial/revocation remains untested.

R2: account ID and nmt-paas bucket supplied; scoped Access Key ID/Secret Access Key have not been received. Real private access/multipart/encrypted restore remains blocked. The local Moto S3 SDK-interception fixture exercised put/get/head/range/list/delete, multipart completion/bad-part rejection/abort and encrypted wrong-key checks. It proves no R2 authorization, privacy, TLS or API compatibility.

Resend: From and an authorized test recipient supplied; the secure API-key request expired without submission. No actual notification send/delivery/bounce/signature proof yet. Domain verification is not inferred from an address.

Only credentials/OTP/domain scope require user input; the agent drives all testing. Do not post secrets in issue comments. Existing accounts being ready is distinct from access received and tested. Evidence staged locally: `provider-access-matrix.json`, `workos-report.json`, `local-s3-contract-fixture.json`, `local-registry.json` under `docs/poc/evidence/2026-11-16-actual-host/`. Report/scripts are in the shared workspace, not committed/pushed. No provider is activated; preserve #27 and linear blockers.
