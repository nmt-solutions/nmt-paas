## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 21.

**Published:** [#54](https://github.com/nmt-solutions/nmt-paas/issues/54). Label: ready-for-agent.

## What to build

An owner binds a verified domain to a service and sees safe routing without access to reserved management origins or SSRF targets.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Verify ownership/uniqueness, generate routes from validated service records and trust forwarded headers only from configured proxies.
- [ ] Reject SSRF redirects, DNS rebinding, alternate/private addresses and foreign or reserved domains.
- [ ] Browser E2E checks HTTPS routing, safe log/output rendering and actionable failed verification.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.

## Blocked by

- T27 — Connect one private service binding and deny foreign routes
