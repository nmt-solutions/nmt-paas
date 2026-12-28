## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 1.

**Reuse existing issue:** [#27](https://github.com/nmt-solutions/nmt-paas/issues/27). The existing issue was reused; no duplicate was created.

**Published:** [#27](https://github.com/nmt-solutions/nmt-paas/issues/27). Label: ready-for-agent.

## What to build

The agent records P19 and verifies activation requirements before the full release (#122).

**POC scope:** P19 from [agent validation #27](https://github.com/nmt-solutions/nmt-paas/issues/27). Follow its exact checks and evidence rules.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] All core checks in existing #27 pass with reproducible real-host evidence and owned-fixture cleanup.
- [ ] Every profile and real integration is classified PASS/FAIL/BLOCKED/UNTESTED, with exact missing inputs and affected activation gates.
- [ ] Keep #27 open through resolution of all required activation checks and cleanup. Story 2 can proceed.
- [ ] Agents execute the tests and attach exact targets, versions/digests, commands/artifacts, redacted outputs, expected/observed results, recovery/cleanup and PASS/FAIL/BLOCKED/UNTESTED evidence; no work is handed back to the human.

## Blocked by

- T01 — Provide secure access to the sample host (#26)
- T03 — POC: prove independent limits and workload isolation (#30)
- T04 — POC: build ordinary JS/TS in a disposable VM (#31)
- T05 — POC: validate PostgreSQL SQL, usable storage and WAL limits (#32)
- T06 — POC: recover PostgreSQL and fence old writers (#33)
- T07 — POC: verify available identity, image, object and email integrations (#34)
- T08 — POC: verify available India billing and provisioning integrations (#35)
