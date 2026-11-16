## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 47.

**Published:** [#85](https://github.com/nmt-solutions/nmt-paas/issues/85). Label: ready-for-agent.

## What to build

An owner declares an API dependency and sees affected job versions held after the linked backend release.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Bind holds to environment and current dependency versions; preserve a fresh hold whenever production may have changed.
- [ ] Distinguish failed release before change from possible change/rollback.
- [ ] Browser E2E covers linked/unlinked backends, in-flight attempt behavior and repeated backend releases.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T58 — Hold older task attempts after a new job release
