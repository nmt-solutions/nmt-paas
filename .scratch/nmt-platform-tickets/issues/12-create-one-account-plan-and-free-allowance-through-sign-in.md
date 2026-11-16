## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 4.

**Published:** [#38](https://github.com/nmt-solutions/nmt-paas/issues/38). Label: ready-for-agent.

## What to build

A WorkOS-authenticated user sees one account plan and Free allowance across all owned projects.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Create the account and initial 200-CU-hour grant once, including callback/reload retries, without an operator allowlist.
- [ ] Show the same ledger/reset information after signing back in; project creation cannot mint or reset allowance.
- [ ] Deny access to another account's plan or usage and gate real identity activation on its POC.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T11 — Initialize fresh NMT test state and show the cleanup result
