## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 1.

**Published:** [#29](https://github.com/nmt-solutions/nmt-paas/issues/29). Label: ready-for-agent.

## What to build

An agent inspects the supplied host, installs permitted prerequisites and boots a real KVM-backed Kata guest.

**POC scope:** P00, P01 from [agent validation #27](https://github.com/nmt-solutions/nmt-paas/issues/27). Follow its exact checks and evidence rules.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Record OS/firmware/CPU/RAM/storage, identity, privileges, existing workloads and bounded test/cleanup scope.
- [ ] Verify usable KVM/vsock and required cgroup v2 controllers; record approved runtime and image versions/digests.
- [ ] Demonstrate an actual guest boot; report missing privileges, incompatible virtualization or insufficient capacity as blockers.
- [ ] Agents execute the tests and attach exact targets, versions/digests, commands/artifacts, redacted outputs, expected/observed results, recovery/cleanup and PASS/FAIL/BLOCKED/UNTESTED evidence; no work is handed back to the human.

## Blocked by

- T01 — Provide secure access to the sample host (existing #26)
