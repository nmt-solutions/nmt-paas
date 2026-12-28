## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 1.

**Published:** [#32](https://github.com/nmt-solutions/nmt-paas/issues/32). Label: ready-for-agent.

## What to build

Real minimum-profile PostgreSQL survives query/connection pressure and safely enforces customer data versus protected reserves.

**POC scope:** P07, P08, P09 from [agent validation #27](https://github.com/nmt-solutions/nmt-paas/issues/27). Follow its exact checks and evidence rules.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Validation decision · 2026-12-22

P08 SQL passed. Before enabling volumes and managed databases (#65–#66), verify P07 and P09 on the real host. Check customer data placement, usable quota, all protected storage, retained WAL, recovery and volume ownership. P11–P13 in #33 can be assessed from separate evidence.

An isolated single-user PostgreSQL 18.6 comparison confirmed that using a dedicated database default tablespace places the heap, primary index and TOAST in the customer tablespace. With the old database default, all three used the base directory. This is a placement check only. Verify the complete usable allowance, metadata, protected space and WAL on the actual volume before activation.

## Acceptance criteria

- [ ] Demonstrate 0.25 CU/1 GB workload RAM/1 GB usable data, approved tuning and reserved administrative connections.
- [ ] Run migrations, transactions, indexes/TOAST, concurrent queries, vacuum, connection exhaustion and storage/WAL/temp stress.
- [ ] Verify dedicated durable encrypted storage, committed markers after restart, protected-reserve warning/suspension and safe growth rejection.
- [ ] Agents execute the tests and attach exact targets, versions/digests, commands/artifacts, redacted outputs, expected/observed results, recovery/cleanup and PASS/FAIL/BLOCKED/UNTESTED evidence; no work is handed back to the human.

## Blocked by

- T02 — POC: inventory the host and boot the pinned Kata stack (#29)
