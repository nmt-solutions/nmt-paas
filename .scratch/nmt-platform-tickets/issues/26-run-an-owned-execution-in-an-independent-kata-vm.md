## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 19.

**Published:** [#52](https://github.com/nmt-solutions/nmt-paas/issues/52). Label: ready-for-agent.

## What to build

The console starts and inspects a bounded execution with its own VM, hardware limits, credential and volume identity.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Use the pinned validated Kata/containerd/QEMU path and separate identities for service/build/task/hook execution classes.
- [ ] Verify guest and host CPU/RAM/PID/FD/storage/time/log enforcement and deny privileged/host-network/shared-sandbox fallback.
- [ ] Browser E2E correlates the operation with real isolated runtime effects and correct failure/cleanup status.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T25 — Reserve hardware or show a bounded capacity wait
