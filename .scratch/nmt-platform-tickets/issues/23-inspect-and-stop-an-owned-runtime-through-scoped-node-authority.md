## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 16.

**Published:** [#49](https://github.com/nmt-solutions/nmt-paas/issues/49). Label: ready-for-agent.

## What to build

An operator controls an owned test runtime through the private restricted node contract and sees its operation result in the console.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Preserve a versioned private authenticated contract for owned start/inspect/stop/bounded-log/capability/maintenance requests.
- [ ] Reject arbitrary Docker/shell/filesystem/MAAS operations, shared host credentials and runtime/mount/device overrides.
- [ ] Browser E2E observes success, foreign-runtime denial and partial/unknown failure without broad host authority.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T22 — Rotate secret keys and revoke affected consumers
