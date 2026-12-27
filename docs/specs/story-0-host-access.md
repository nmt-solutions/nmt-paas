## Story 0 — Secure sample-host access handoff

As the host owner, I want to provide SSH or equivalent access to one sample host,
so that AI agents can drive hardware and software POCs without me running them.

**Owner:** human. **Label:** ready-for-human. **Dependencies:** none.
**Blocks:** host validation in Story 1. The accepted boot baseline (#29) lets Story 2 proceed.

### The human's only initial task

- [ ] Provide the sample host's address or linked remote-execution target,
      SSH port/username or equivalent connection details, and expected host identity.
- [ ] Deliver the access credential through the approved secure mechanism.
      Do not paste private keys, passwords or tokens into an issue or ordinary chat.
- [ ] Confirm the supplied host is the authorized sample target for bounded
      hardware/software POCs and installation of necessary test prerequisites.
      The agent checks actual permissions and existing workloads before changes.
- [ ] The agent verifies a successful connection and records only redacted
      target/identity/privilege metadata, then this handoff can be closed.

### Work explicitly assigned to AI agents, not the human

Agents inspect hardware/OS/KVM/cgroups/storage/network, install permitted
runtime/test packages, create isolated synthetic fixtures, run the POCs, collect
logs/measurements, diagnose failures, report exact missing access/capabilities
and clean up their own test resources. The human does not manually install
Linux/Docker/PostgreSQL or execute the test checklist.

No paid provider account, second machine or predefined large host is assumed
from this handoff. Agents inspect what exists and report actual blockers at the
relevant step. Host reimage, unrelated deletion, new infrastructure spending and
live financial actions need their own explicit authority.

### Exit evidence

A successful agent-verified connection to the intended target, the secure
credential reference, effective identity/privileges and allowed POC scope.
Do not attach credential values. No hardware/provider test PASS is required to
close Story 0: those results belong to **agent Story 1**.

Main specification: https://github.com/nmt-solutions/nmt-paas/issues/28
Agent validation: https://github.com/nmt-solutions/nmt-paas/issues/27
