## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 1.

**Published:** [#30](https://github.com/nmt-solutions/nmt-paas/issues/30). Label: ready-for-agent.

## What to build

Two disposable guests enforce their own hardware limits and cannot reach protected networks, host authority or foreign secrets.

**POC scope:** P02, P03, P04, P06 from [agent validation #27](https://github.com/nmt-solutions/nmt-paas/issues/27). Follow its exact checks and evidence rules.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Validation decision · 2026-12-22

Keep workload admission disabled. The patched PID test covers one primitive. Verify the supported runtime across apps, Jobs, builds and PostgreSQL, including overhead, recovery and storage. P04 networking and P06 build secret separation passed their bounded tests.

## Acceptance criteria

- [ ] Demonstrate free app/task and minimum PG limits, CPU quotas, separate guest identities and bounded resource stress.
- [ ] Measure boot/steady overhead and p99 basis; preserve workload allocations and another guest's responsiveness.
- [ ] Exercise IPv4/IPv6 allow/deny paths, secret canaries, mount/runtime overrides and log/PID/FD exhaustion; retain redacted evidence.
- [ ] Agents execute the tests and attach exact targets, versions/digests, commands/artifacts, redacted outputs, expected/observed results, recovery/cleanup and PASS/FAIL/BLOCKED/UNTESTED evidence; no work is handed back to the human.

## Blocked by

- T02 — POC: inventory the host and boot the pinned Kata stack
