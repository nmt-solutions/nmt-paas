## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 1.

**Published:** [#33](https://github.com/nmt-solutions/nmt-paas/issues/33). Label: ready-for-agent.

## What to build

An agent restores encrypted base/WAL backups and proves stop/wake/resize and fencing primitives on disposable targets.

**POC scope:** P11, P12, P13 from [agent validation #27](https://github.com/nmt-solutions/nmt-paas/issues/27). Follow its exact checks and evidence rules.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Validation decision · 2026-12-22

The November actual-host evidence covers P11–P13. Local archive transport and the disposable KVM reboot have limited scope. PostgreSQL storage and protection remain gated by #32.

## Acceptance criteria

- [x] Restore named timestamps with actual SQL markers and separately held/rotated keys; label local archive transport accurately.
- [x] Exercise resize reconnects, idle wake versus deliberate stop, interrupted replacement and an exclusive writer volume.
- [x] Simulate partition/lost stop acknowledgment/reboot; prove termination or retain recovery-required capacity instead of an unsafe replacement.
- [x] Agents execute the tests and attach exact targets, versions/digests, commands/artifacts, redacted outputs, expected/observed results, recovery/cleanup and PASS/FAIL/BLOCKED/UNTESTED evidence; no work is handed back to the human.

## Blocked by

- T02 — POC: inventory the host and boot the pinned Kata stack (#29)
