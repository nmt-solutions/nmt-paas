## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 68.

**Published:** [#112](https://github.com/nmt-solutions/nmt-paas/issues/112). Label: ready-for-agent.

## What to build

An operator drains owned work, proves stop/fencing, revokes identity and verifies sanitization before releasing an approved ephemeral machine.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Preserve or safely migrate persistent data and retain uncertain reservations until termination is proven.
- [ ] Never automatically reclaim controller or persistent-database hosts or reimage the sample host without separate authority.
- [ ] Browser E2E verifies drain/release progress, partial failure recovery and sanitization evidence on permitted targets.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T85 — Provision one approved MAAS ephemeral machine
