## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 51.

**Published:** [#90](https://github.com/nmt-solutions/nmt-paas/issues/90). Label: ready-for-agent.

## What to build

The account usage view reconciles exact resource-attributed compute from every project, including idle runtimes, builds, tasks and hooks.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Use max(vCPU, RAM/4 GB) times running time and integer milliCU-milliseconds; stopped resources and released waits stop accruing.
- [ ] Reconcile boot/stop/resize/replacement overlap and lost acknowledgments without duplicate charging or per-project grants.
- [ ] Browser E2E compares a mixed-resource timeline against the account/project/resource breakdown and preserved consumed usage.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T63 — Explore task attempts, checkpoints, results and hooks
