## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 41.

**Published:** [#79](https://github.com/nmt-solutions/nmt-paas/issues/79). Label: ready-for-agent.

## What to build

An owner saves a schedule and sees deduplicated future occurrences run against the newest successful eligible release.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist schedule occurrence identity and account active-schedule limits with a 60-second minimum interval.
- [ ] Skip occurrences missed during quota suspension and retain absolute run deadlines.
- [ ] Browser E2E uses controlled time for occurrence dedupe, release selection and next-future resume.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T52 — Retry only declared-safe tasks with bounded policy
