## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 22.

**Published:** [#55](https://github.com/nmt-solutions/nmt-paas/issues/55). Label: ready-for-agent.

## What to build

After a partition or lost stop acknowledgment, the console preserves an execution's reservation until termination or fencing is proven.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Use generations, locally enforced expiring leases, heartbeat/renewal bounds and stale-result rejection.
- [ ] Do not infer death from heartbeat loss or start a duplicate writer/unsafe attempt.
- [ ] Demonstrate stop/fence evidence and bounded recovery through a browser-visible incident workflow.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T28 — Attach a verified HTTPS domain and reject unsafe destinations
