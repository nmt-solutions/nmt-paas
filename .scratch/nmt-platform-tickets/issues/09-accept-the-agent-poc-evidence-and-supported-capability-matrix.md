## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 1.

**Reuse existing issue:** [#27](https://github.com/nmt-solutions/nmt-paas/issues/27). The existing issue was reused; no duplicate was created.

**Published:** [#27](https://github.com/nmt-solutions/nmt-paas/issues/27). Label: ready-for-agent.

## What to build

The agent produces the P19 report, confirms mandatory core PASS and closes the existing validation gate before feature implementation.

**POC scope:** P19 from [agent validation #27](https://github.com/nmt-solutions/nmt-paas/issues/27). Follow its exact checks and evidence rules.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] All core checks in existing #27 pass with reproducible real-host evidence and owned-fixture cleanup.
- [ ] Every profile and real integration is classified PASS/FAIL/BLOCKED/UNTESTED, with exact missing inputs and affected activation gates.
- [ ] Preserve #27's existing scope/body; add the final POC-ticket blocker, retain its #26 prerequisite, and do not claim production readiness.
- [ ] Agents execute the tests and attach exact targets, versions/digests, commands/artifacts, redacted outputs, expected/observed results, recovery/cleanup and PASS/FAIL/BLOCKED/UNTESTED evidence; no work is handed back to the human.

## Blocked by

- T08 — POC: verify available India billing and provisioning integrations
- Existing #26 remains a direct access prerequisite; the new preceding POC ticket is added as a native blocker.
