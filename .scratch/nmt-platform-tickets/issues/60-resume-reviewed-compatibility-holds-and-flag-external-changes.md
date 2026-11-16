## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 48.

**Published:** [#86](https://github.com/nmt-solutions/nmt-paas/issues/86). Label: ready-for-agent.

## What to build

An owner explicitly acknowledges one held release against current dependencies or manually flags an external API compatibility change.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Scope acknowledgment to release/environment/dependency versions and deny stale acknowledgment replay.
- [ ] Force apply, quota restoration and an older email cannot clear a newer hold.
- [ ] Browser E2E demonstrates manual external hold/resume and independent quota/deadline/retry restrictions.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T59 — Hold task versions when their linked backend changes
