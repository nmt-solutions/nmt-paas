## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 1.

**Published:** [#32](https://github.com/nmt-solutions/nmt-paas/issues/32). Label: ready-for-agent.

## What to build

Real minimum-profile PostgreSQL survives query/connection pressure and safely enforces customer data versus protected reserves.

**POC scope:** P07, P08, P09 from [agent validation #27](https://github.com/nmt-solutions/nmt-paas/issues/27). Follow its exact checks and evidence rules.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Demonstrate 0.25 CU/1 GB workload RAM/1 GB usable data, approved tuning and reserved administrative connections.
- [ ] Run migrations, transactions, indexes/TOAST, concurrent queries, vacuum, connection exhaustion and storage/WAL/temp stress.
- [ ] Verify dedicated durable encrypted storage, committed markers after restart, protected-reserve warning/suspension and safe growth rejection.
- [ ] Agents execute the tests and attach exact targets, versions/digests, commands/artifacts, redacted outputs, expected/observed results, recovery/cleanup and PASS/FAIL/BLOCKED/UNTESTED evidence; no work is handed back to the human.

## Blocked by

- T04 — POC: build ordinary JS/TS in a disposable VM
