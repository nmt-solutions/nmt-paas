## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 72.

**Published:** [#119](https://github.com/nmt-solutions/nmt-paas/issues/119). Label: ready-for-agent.

## What to build

The platform has one supported active TypeScript server implementation model with no remaining legacy callers or duplicate execution paths.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Contract/remove the old compatibility forms only after all migration batches and call-site inventory are complete.
- [ ] Verify the full UI/SDK/Go contract suite and root formatting/lint/type checks before claiming server-wide compliance.
- [ ] Preserve ordinary customer JS/TS, browser React and the restricted Go implementation.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T92 — Migrate remaining worker, task and provider workflows to Effect
