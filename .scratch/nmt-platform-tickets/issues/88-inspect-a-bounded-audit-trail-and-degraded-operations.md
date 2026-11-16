## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 70.

**Published:** [#114](https://github.com/nmt-solutions/nmt-paas/issues/114). Label: ready-for-agent.

## What to build

An administrator filters ownership-scoped audit records and identifies degraded runtime, quota, provisioning, backup or notification state.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Record the required identity/secret/release/command/backup/payment/policy events without credential or customer secret output.
- [ ] Retain security audit records for 365 days and expose bounded authorized search/diagnostics.
- [ ] Browser E2E covers event visibility, foreign denial and an actionable degraded-state incident.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T87 — Verify supported CLI and SDK actions against console state
