## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 62.

**Published:** [#103](https://github.com/nmt-solutions/nmt-paas/issues/103). Label: ready-for-agent.

## What to build

An authorized owner/execution stores or retrieves a verified artifact/result/backup without public bucket access or parent credentials.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Use separate private R2 artifact/backup scopes, authenticated headers, manifests/hashes and bounded expiring uploads/reads.
- [ ] Exercise actual required S3 and multipart failure/abort behavior; keep backup encryption keys outside object storage.
- [ ] Browser E2E covers permitted download/upload, foreign/expired/oversized denial and truthful provider errors; require real P10 verification.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T76 — Deliver durable owner notifications and show delivery failures
