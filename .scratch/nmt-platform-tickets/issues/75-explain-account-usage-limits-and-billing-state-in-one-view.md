## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 60.

**Published:** [#101](https://github.com/nmt-solutions/nmt-paas/issues/101). Label: ready-for-agent.

## What to build

An owner drills from account totals into project/resource usage and sees reset/expiry, hardware eligibility, queued capacity and purchase/renewal state.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Keep project/app counts unlimited while clearly showing finite storage/transfer, active-CU and concurrency.
- [ ] Present actionable suspension, quotation, incomplete-consent and recovery state without hidden fees.
- [ ] Browser E2E covers ownership, reload, boundary updates and consistent errors across supported actions.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T74 — Reconcile 48-hour renewal-only grace without duplicate grants
