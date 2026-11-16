## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 65.

**Published:** [#108](https://github.com/nmt-solutions/nmt-paas/issues/108). Label: ready-for-agent.

## What to build

The console reports node loss/revocation and recovers only work whose old execution is conclusively terminated or fenced.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Exercise partition, reboot, stale assignment/result and revoked node credentials across actual supported nodes.
- [ ] Quarantine uncertain capacity and preserve writer/retry safety instead of speculative replacement.
- [ ] Browser E2E shows recovery/blocked state, retained data and exactly one current execution authority.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T81 — Add another private workload node and place owned work
