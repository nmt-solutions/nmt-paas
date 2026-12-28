## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 1.

**Published:** [#35](https://github.com/nmt-solutions/nmt-paas/issues/35). Label: ready-for-agent.

## What to build

An agent checks authorized Razorpay India/INR and MAAS feasibility without assuming extra machines, live charges or provider approval.

**POC scope:** P16, P18 from [agent validation #27](https://github.com/nmt-solutions/nmt-paas/issues/27). Follow its exact checks and evidence rules.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Validation decision · 2026-12-22

The standalone pre-implementation Razorpay and MAAS rehearsals are deprecated. Verify the payment adapter in test mode before paid activation (#96–#100). Test provisioning on an authorized disposable target before #111–#112. The previous erase failed and the disk must remain quarantined. Existing-host bootstrap (#110) does not depend on MAAS. Retain both real acceptance requirements for #122.

## Acceptance criteria

- [ ] With authorized access, test Orders/capture, fixed future renewals, replacement mandate consent, signed event replay and unknown-outcome reconciliation.
- [ ] With authorized disposable targets, test MAAS allocate/deploy/bootstrap/drain/release, response-loss reconciliation and sanitization.
- [ ] Record unavailable merchant/controller/target/permission as a precise activation blocker; do not reimage the sample host or perform unapproved live financial actions.
- [ ] Agents execute the tests and attach exact targets, versions/digests, commands/artifacts, redacted outputs, expected/observed results, recovery/cleanup and PASS/FAIL/BLOCKED/UNTESTED evidence; no work is handed back to the human.

## Blocked by

None.
