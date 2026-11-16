## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 67.

**Published:** [#111](https://github.com/nmt-solutions/nmt-paas/issues/111). Label: ready-for-agent.

## What to build

A policy-approved request allocates, deploys and enrolls one MAAS worker while uncertain responses converge on the intended machine.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Use verified MAAS API 2.0/private BMC access and approved pool/immutable identities.
- [ ] Inject lost allocation/deploy responses, verify inventory before retry and keep long-lived credentials out of bootstrap logs.
- [ ] Browser E2E follows the durable operation and failure recovery; actual provisioning stays gated on P18 authority/evidence.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T84 — Bootstrap an approved existing host through a durable operation
