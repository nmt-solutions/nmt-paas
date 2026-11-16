## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 65.

**Published:** [#107](https://github.com/nmt-solutions/nmt-paas/issues/107). Label: ready-for-agent.

## What to build

An operator enrolls a second eligible node and sees work placed on verified capacity without customer task-code changes.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Preserve private authenticated cross-node networking, ownership, reservations and scoped image/data transport.
- [ ] Reject stale capability advertisements and do not combine several small hosts into one oversized PG instance.
- [ ] Browser E2E verifies placement, capacity status and continued account attribution; real extra-host access is a recorded prerequisite.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T80 — Enforce storage and public-transfer exhaustion locally
