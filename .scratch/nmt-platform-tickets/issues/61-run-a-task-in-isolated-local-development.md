## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 49.

**Published:** [#87](https://github.com/nmt-solutions/nmt-paas/issues/87). Label: ready-for-agent.

## What to build

An author exercises ordinary customer task modules locally using separate state and credentials visible as development execution.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Keep local secrets/data/identities isolated from production and use the same SDK task/checkpoint contract.
- [ ] Prevent local configuration or credentials from authorizing production operations.
- [ ] Demonstrate the local run and its supported UI/dev diagnostics, with supporting SDK integration tests.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T60 — Resume reviewed compatibility holds and flag external changes
