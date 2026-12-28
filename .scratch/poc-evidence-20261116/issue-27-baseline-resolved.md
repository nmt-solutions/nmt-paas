Baseline blocker resolved — 2026-11-16.

The user accepts the already-tested latest-LTS host and requires no test on
another Ubuntu version. **P01 is PASS on Ubuntu 26.04.1 LTS x86_64 / host kernel
7.0.0-43-generic**, host-baseline revision **2026-11-16.1**, using the recorded
real KVM/Kata boot and pinned-bundle evidence. P00/P01 inventory/boot ticket #29
can close; this aggregate gate stays open.

The runtime ADR, host contract, catalog metadata, specs and generated POC
assessment now carry the same explicit pin. Numeric catalog 2026-11-07.3 is
unchanged. Future OS/kernel/runtime changes need their own evidence; no other
Ubuntu test or physical-host change is required now.

Current classification: PASS P00/P01/P06/P08/P11/P12/P13; FAIL
P02/P03/P04/P05/P07/P09/P18; BLOCKED P10/P14/P15/P16/P17/P19. Core containment,
quota and IPv6 failures are not waived. Next blocked integration is P10/private
R2, which needs scoped credentials through separate secure forms.

Updated report: `docs/poc/actual-host-poc-results-2026-11-16.md`; exact pin:
`docs/config/platform-defaults.v1.json` under `runtime.hostBaseline`.
These local artifacts are not committed/pushed yet. No raw host tests were
rerun or retrospectively altered.
