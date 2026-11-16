## Parent

[Specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) — source Story 31.

## What to build

The database console shows truthful customer data usage and safe growth rejection while protected system/WAL space remains available.

**Approved limits:** [catalog 2026-11-07.3](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875). No separate PG allowance, project-count fee, unsafe fallback or unsupported hardware claim.

## Acceptance criteria

- [ ] Minimum profile provides 0.25 CU/1 GB RAM/1 GB relation/index/TOAST data plus protected overhead.
- [ ] Exercise WAL/temp/long-transaction/checkpoint pressure and safe warning/suspension thresholds without weakening durability.
- [ ] Browser E2E shows quota failure, existing data/recovery access and untouched sibling resources.
- [ ] Drive the delivered behavior through primary browser UI E2E acceptance, with supporting API/SDK/adapter tests for failure boundaries; assert persistent status and observable resource effects, not private calls.
- [ ] Use readable formatted NMT-owned server code with the approved Effect conventions; run meaningful affected checks plus formatting, lint and type checks. Preserve the parent ownership, hardware, CU-hour, retention and activation contracts.
