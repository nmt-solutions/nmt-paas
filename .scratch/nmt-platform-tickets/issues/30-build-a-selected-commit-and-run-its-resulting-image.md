## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 23.

**Published:** [#56](https://github.com/nmt-solutions/nmt-paas/issues/56). Label: ready-for-agent.

## What to build

An owner requests one source release and sees its code build in a disposable VM, then serve from the resulting immutable image.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Use validated rootless BuildKit with process sandboxing and bounded time/scratch/OCI output.
- [ ] Keep host sockets, arbitrary mounts and registry publication authority out of repository-controlled code.
- [ ] Browser E2E verifies source commit, build/status/logs, image identity and the running result or a preserved prior version on failure.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T29 — Expose recovery-required state after uncertain termination
