## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 18.

**Published:** [#51](https://github.com/nmt-solutions/nmt-paas/issues/51). Label: ready-for-agent.

## What to build

A resource start request reserves its workload plus measured overhead or visibly waits/rejects when account or host capacity is unavailable.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Reserve CPU/RAM/data/scratch/image/system/maintenance capacity before execution without overcommit.
- [ ] Include catalog platform/sandbox safety floors or measured p99 plus 25%, whichever is greater.
- [ ] Browser E2E covers two competing requests, a bounded wait deadline, reservation cleanup and no phantom running state.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T24 — Enroll a verified node and revoke its capacity advertisement
