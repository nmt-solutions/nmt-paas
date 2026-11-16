## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 26.

**Published:** [#59](https://github.com/nmt-solutions/nmt-paas/issues/59). Label: ready-for-agent.

## What to build

A signed source push requests a quota-checked release and the console tracks coalesced commits without old completions replacing newer production.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Verify GitHub App webhook/source authority and only trigger the selected deployed branch.
- [ ] Coalesce pending work to newest commit, retain history and do not kill active builds solely for a newer push.
- [ ] Browser E2E verifies queued commits, stale completion races and correct production selection.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T32 — Apply releases through one warning and force flow
