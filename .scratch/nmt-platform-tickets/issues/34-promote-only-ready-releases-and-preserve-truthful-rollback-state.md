## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 27.

**Published:** [#60](https://github.com/nmt-solutions/nmt-paas/issues/60). Label: ready-for-agent.

## What to build

The console promotes a ready replacement and retains the previous serving version when readiness fails.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Enforce 120-second readiness, one replacement overlap and 180-second maximum overlap within capacity.
- [ ] Record source/image/release identity and prevent stale promotion.
- [ ] Exercise failure before versus after possible production change; preserve or refresh compatibility state appropriately through rollback.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T33 — Automatically release deployed-branch pushes without stale promotion
