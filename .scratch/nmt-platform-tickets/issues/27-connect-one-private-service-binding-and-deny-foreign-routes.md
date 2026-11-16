## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 20.

**Published:** [#53](https://github.com/nmt-solutions/nmt-paas/issues/53). Label: ready-for-agent.

## What to build

An owner enables one explicit project-private connection while protected and other-project networks remain unreachable.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist binding ownership and apply IPv4/IPv6 infrastructure policy outside customer-code cooperation.
- [ ] Prove the declared connection succeeds while management, metadata, internal databases, MAAS/BMC and foreign targets fail.
- [ ] Browser E2E shows binding changes and denied cross-project attempts without broad private-network exemption.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T26 — Run an owned execution in an independent Kata VM
