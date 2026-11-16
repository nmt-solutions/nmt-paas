## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Stories 38, 64.

**Published:** [#76](https://github.com/nmt-solutions/nmt-paas/issues/76). Label: ready-for-agent.

## What to build

A task submission returns one accepted run identity, queues it durably and rejects duplicate/conflicting or oversized requests correctly.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Persist acceptance and outbox intent before acknowledgment; scope key/fingerprint to project/environment.
- [ ] Enforce payload, queue-byte/count and fanout limits; retain idempotency at least 30 days after acceptance and terminal state without active expiry.
- [ ] Browser E2E covers lost response/resubmit, conflicting keys, quota-zero unaccepted rejection and foreign definitions.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T49 — Publish immutable job releases without moving existing runs
