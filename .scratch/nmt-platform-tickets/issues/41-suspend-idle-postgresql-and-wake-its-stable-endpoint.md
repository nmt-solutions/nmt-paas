## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 32.

**Published:** [#67](https://github.com/nmt-solutions/nmt-paas/issues/67). Label: ready-for-agent.

## What to build

An eligible idle database stops compute and wakes on the next connection while manual, quota and administrative stops remain stopped.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist the suspension reason and plan-specific idle timeout/disable eligibility.
- [ ] Close/reconnect clients safely, preserve endpoint/volume identity and stop compute accounting after confirmed termination.
- [ ] Browser E2E distinguishes idle wake from forbidden wake and verifies no sibling resource resizing.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T40 — Enforce usable PostgreSQL storage without consuming its system reserve
