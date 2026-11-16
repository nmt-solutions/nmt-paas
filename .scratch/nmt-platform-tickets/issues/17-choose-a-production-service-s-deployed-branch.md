## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 9.

**Published:** [#43](https://github.com/nmt-solutions/nmt-paas/issues/43). Label: ready-for-agent.

## What to build

An owner selects the default or another repository branch for the project's single production environment.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist independent service source root/commands/branch settings and validate access to the selected repository/commit.
- [ ] Browser reload preserves the selection and foreign repository access fails.
- [ ] Keep preview/staging creation unavailable in this first release.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T16 — Create unlimited optional project and service definitions
