## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 24.

**Published:** [#57](https://github.com/nmt-solutions/nmt-paas/issues/57). Label: ready-for-agent.

## What to build

A release uses authorized source/build secrets and trusted digest publication while its provenance and safety outcome are visible.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Separate repository-fetch authority, temporary build-secret delivery and management registry publication.
- [ ] Validate extraction/symlinks, partition caches and inspect real layers for platform-injected secret canaries; scan dependencies/images.
- [ ] Browser E2E shows commit/provenance/publication failure, never credentials; require actual GHCR verification before activation.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T30 — Build a selected commit and run its resulting image
