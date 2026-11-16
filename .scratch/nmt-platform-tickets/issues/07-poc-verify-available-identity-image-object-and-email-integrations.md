## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 1.

**Published:** [#34](https://github.com/nmt-solutions/nmt-paas/issues/34). Label: ready-for-agent.

## What to build

An agent tests authorized WorkOS/GitHub, GHCR, R2 and Resend access and records exact activation blockers where access is missing.

**POC scope:** P10, P14, P15, P17 from [agent validation #27](https://github.com/nmt-solutions/nmt-paas/issues/27). Follow its exact checks and evidence rules.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Run available real signed identity/source/domain, private digest-image and encrypted private-object round trips with negative permission checks.
- [ ] Exercise available real sender delivery/bounce/signature/idempotency behavior without contacting real customers.
- [ ] For unavailable access, record the smallest missing input and affected feature gate; local fixtures never count as real provider PASS.
- [ ] Agents execute the tests and attach exact targets, versions/digests, commands/artifacts, redacted outputs, expected/observed results, recovery/cleanup and PASS/FAIL/BLOCKED/UNTESTED evidence; no work is handed back to the human.

## Blocked by

- T06 — POC: recover PostgreSQL and fence old writers
