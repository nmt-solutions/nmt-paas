## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 46.

**Published:** [#84](https://github.com/nmt-solutions/nmt-paas/issues/84). Label: ready-for-agent.

## What to build

A new job release pauses future starts/retries/checkpoint resumptions of affected older runs and shows a compatibility-review notice.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist the immutable old release and hold reason; queue an owner notification durably.
- [ ] Already-running attempts continue unless separately cancelled.
- [ ] Browser E2E verifies new unversioned work selects the new release and old future attempts stay held across restart.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T57 — Run bounded failure and cancellation hooks as separate attempts
