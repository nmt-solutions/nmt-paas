## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 63.

**Published:** [#104](https://github.com/nmt-solutions/nmt-paas/issues/104). Label: ready-for-agent.

## What to build

An operator removes only unreferenced owned registry content while pinned runs, current releases and rollback records retain their images.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Keep trusted publisher/broker and separate GC authority; nodes receive only execution-authorized digest content.
- [ ] Verify ownership/reference checks and reconcile partial GC without deleting foreign or active images.
- [ ] Browser E2E shows the cleanup plan/result and a negative referenced-image case using actual verified registry behavior.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T77 — Upload and download private bounded artifacts through the gateway
