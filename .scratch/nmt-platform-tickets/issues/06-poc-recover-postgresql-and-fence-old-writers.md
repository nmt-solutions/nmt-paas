## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 1.

**Published:** [#33](https://github.com/nmt-solutions/nmt-paas/issues/33). Label: ready-for-agent.

## What to build

An agent restores encrypted base/WAL backups and proves stop/wake/resize and fencing primitives on disposable targets.

**POC scope:** P11, P12, P13 from [agent validation #27](https://github.com/nmt-solutions/nmt-paas/issues/27). Follow its exact checks and evidence rules.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Restore named timestamps with actual SQL markers and separately held/rotated keys; label local archive transport accurately.
- [ ] Exercise resize reconnects, idle wake versus deliberate stop, interrupted replacement and an exclusive writer volume.
- [ ] Simulate partition/lost stop acknowledgment/reboot; prove termination or retain recovery-required capacity instead of an unsafe replacement.
- [ ] Agents execute the tests and attach exact targets, versions/digests, commands/artifacts, redacted outputs, expected/observed results, recovery/cleanup and PASS/FAIL/BLOCKED/UNTESTED evidence; no work is handed back to the human.

## Blocked by

- T05 — POC: validate PostgreSQL SQL, usable storage and WAL limits
