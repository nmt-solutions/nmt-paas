Actual-host/provider assessment — 2026-11-16, Codex agent. **P18 FAIL; P16 BLOCKED. Keep provisioning and checkout activation gated.**

The agent created real MAAS 3.7.5/API 2.0 on a private Ubuntu 24.04 VM. Controller `rebrww` is excluded from release. Sole authorized disposable target `dxhy4x` passed real PXE commissioning/tests, was allocated once, reconciled after discarding the successful allocation response, deployed Ubuntu 24.04.5/kernel 6.8.0-149 and accepted SSH. No additional machine or paid capacity was acquired; the physical sample host was not reimaged/rebooted.

**Sanitization failed:** MAAS reported release/erasure and Ready, but an independent read of all 25,769,803,776 logical disk bytes found 3,315,744,663 nonzero bytes and the synthetic canary still present. Omitting optional request flags and explicitly setting both controller erase-mode flags false did not change the observed disk hash. This is a failed feasibility check, not a secure-erase claim or a proven root cause.

`mark_broken` returned 403. The agent instead installed a local quarantine marker and proved the allowlisted virtual BMC denies power-on with 409. The failed disk remains private/offline and must not be reused. The test SSH key was removed; the API token was revoked (204, subsequent machine read 401). VMs/BMC service stopped and private lab network/firewall drained. Production physical BMC/media sanitization remains untested.

The custom cloud-init fixture originally supplied a YAML object as file content. Actual deployment/SSH worked but its bootstrap marker failed. The corrected payload reproduced red/green behavior in the real cloud-init write_files module; full automatic bootstrap/production node enrollment still needs acceptance. The allocation collector also initially assumed a non-serialized agent_name field; it recovered the exact allowed system ID/owner without issuing a second allocation.

P16: India/INR selected, but Razorpay test keys, enabled-method/merchant evidence and approved INR bindings have not been received/verified. Only explicitly synthetic arithmetic/signature/replay fixtures ran. No live charge/refund or production price was invented.

Agent owns MAAS erase/permission investigation and bootstrap/enrollment retest. User supplies test billing credentials securely and suitable disposable physical BMC authority only for physical acceptance. No BIOS action is needed. Evidence/report/scripts are staged in the shared workspace under `docs/poc/` and `scripts/poc/actual-host/`, not committed/pushed. Preserve #27 and linear blockers.
