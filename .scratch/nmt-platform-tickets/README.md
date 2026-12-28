# Published NMT platform tickets

**Status: published and verified after user approval.**

Source: [specification #28](https://github.com/nmt-solutions/nmt-paas/issues/28) and its
[approved numeric catalog](https://github.com/nmt-solutions/nmt-paas/issues/28#issuecomment-6705649875).

**96 linked tickets: 94 new issues and reused #26/#27.** All 76 source stories
and 20 POC IDs are covered. Each product ticket delivers a complete UI-to-state/
resource behavior; POC and operational gates require actual bounded evidence.

## Execution order

- The completed host access and boot checks (#26 and #29) allow T10 (#36) to begin.
- T03–T08 are independent validation tickets. Their old serial order and the blanket POC requirement before implementation are **deprecated**.
- T09 (#27) tracks feature activation and final validation. T10–T96 retain product order. T96 (#122) also requires #27.
- The original publication records are historical. The manifest and issue details reflect the revised dependencies.
- UI E2E remains primary product acceptance; each resource keeps its own hardware and shares the account CU-hour pool.

## Published tickets

1. **T01 — [Provide secure access to the sample host](https://github.com/nmt-solutions/nmt-paas/issues/26)** — [local detail](issues/01-provide-secure-access-to-the-sample-host.md)

   **Blocked by:** None (human access handoff).

   **What it delivers:** The human supplies SSH/equivalent access; an agent verifies the intended host and permitted test scope.

2. **T02 — [POC: inventory the host and boot the pinned Kata stack](https://github.com/nmt-solutions/nmt-paas/issues/29)** — [local detail](issues/02-poc-inventory-the-host-and-boot-the-pinned-kata-stack.md)

   **Blocked by:** [#26](https://github.com/nmt-solutions/nmt-paas/issues/26).

   **What it delivers:** An agent inspects the supplied host, installs permitted prerequisites and boots a real KVM-backed Kata guest.

3. **T03 — [POC: prove independent limits and workload isolation](https://github.com/nmt-solutions/nmt-paas/issues/30)** — [local detail](issues/03-poc-prove-independent-limits-and-workload-isolation.md)

   **Blocked by:** [#29](https://github.com/nmt-solutions/nmt-paas/issues/29).

   **What it delivers:** Two disposable guests enforce their own hardware limits and cannot reach protected networks, host authority or foreign secrets.

4. **T04 — [POC: build ordinary JS/TS in a disposable VM](https://github.com/nmt-solutions/nmt-paas/issues/31)** — [local detail](issues/04-poc-build-ordinary-js-ts-in-a-disposable-vm.md)

   **Blocked by:** [#29](https://github.com/nmt-solutions/nmt-paas/issues/29).

   **What it delivers:** A representative FE, BE and task package builds in rootless BuildKit and exports a runnable immutable OCI image.

5. **T05 — [POC: validate PostgreSQL SQL, usable storage and WAL limits](https://github.com/nmt-solutions/nmt-paas/issues/32)** — [local detail](issues/05-poc-validate-postgresql-sql-usable-storage-and-wal-limits.md)

   **Blocked by:** [#29](https://github.com/nmt-solutions/nmt-paas/issues/29).

   **What it delivers:** Real minimum-profile PostgreSQL survives query/connection pressure and safely enforces customer data versus protected reserves.

6. **T06 — [POC: recover PostgreSQL and fence old writers](https://github.com/nmt-solutions/nmt-paas/issues/33)** — [local detail](issues/06-poc-recover-postgresql-and-fence-old-writers.md)

   **Blocked by:** [#29](https://github.com/nmt-solutions/nmt-paas/issues/29).

   **What it delivers:** An agent restores encrypted base/WAL backups and proves stop/wake/resize and fencing primitives on disposable targets.

7. **T07 — [POC: verify available identity, image, object and email integrations](https://github.com/nmt-solutions/nmt-paas/issues/34)** — [local detail](issues/07-poc-verify-available-identity-image-object-and-email-integrations.md)

   **Blocked by:** None.

   **What it delivers:** An agent tests authorized WorkOS/GitHub, GHCR, R2 and Resend access and records exact activation blockers where access is missing.

8. **T08 — [POC: verify available India billing and provisioning integrations](https://github.com/nmt-solutions/nmt-paas/issues/35)** — [local detail](issues/08-poc-verify-available-india-billing-and-provisioning-integrations.md)

   **Blocked by:** None.

   **What it delivers:** An agent checks authorized Razorpay India/INR and MAAS feasibility without assuming extra machines, live charges or provider approval.

9. **T09 — [Accept the agent POC evidence and supported-capability matrix](https://github.com/nmt-solutions/nmt-paas/issues/27)** — [local detail](issues/09-accept-the-agent-poc-evidence-and-supported-capability-matrix.md)

   **Blocked by:** [#26](https://github.com/nmt-solutions/nmt-paas/issues/26), [#30](https://github.com/nmt-solutions/nmt-paas/issues/30), [#31](https://github.com/nmt-solutions/nmt-paas/issues/31), [#32](https://github.com/nmt-solutions/nmt-paas/issues/32), [#33](https://github.com/nmt-solutions/nmt-paas/issues/33), [#34](https://github.com/nmt-solutions/nmt-paas/issues/34), [#35](https://github.com/nmt-solutions/nmt-paas/issues/35).

   **What it delivers:** The agent records P19 and verifies activation requirements before the full release (#122).

10. **T10 — [Prefactor the existing status/log UI into the E2E acceptance harness](https://github.com/nmt-solutions/nmt-paas/issues/36)** — [local detail](issues/10-prefactor-the-existing-status-log-ui-into-the-e2e-acceptance-harness.md)

    **Blocked by:** [#29](https://github.com/nmt-solutions/nmt-paas/issues/29).

    **What it delivers:** A signed-in owner can inspect an existing deployment and bounded logs through a browser-tested workflow while new Effect services preserve current public contracts.

11. **T11 — [Initialize fresh NMT test state and show the cleanup result](https://github.com/nmt-solutions/nmt-paas/issues/37)** — [local detail](issues/11-initialize-fresh-nmt-test-state-and-show-the-cleanup-result.md)

    **Blocked by:** [#36](https://github.com/nmt-solutions/nmt-paas/issues/36).

    **What it delivers:** An authorized operator initializes verified disposable NMT project state and sees retained unrelated resources and any incomplete cleanup.

12. **T12 — [Create one account plan and Free allowance through sign-in](https://github.com/nmt-solutions/nmt-paas/issues/38)** — [local detail](issues/12-create-one-account-plan-and-free-allowance-through-sign-in.md)

    **Blocked by:** [#37](https://github.com/nmt-solutions/nmt-paas/issues/37).

    **What it delivers:** A WorkOS-authenticated user sees one account plan and Free allowance across all owned projects.

13. **T13 — [Protect management sessions and sensitive administrator actions](https://github.com/nmt-solutions/nmt-paas/issues/39)** — [local detail](issues/13-protect-management-sessions-and-sensitive-administrator-actions.md)

    **Blocked by:** [#38](https://github.com/nmt-solutions/nmt-paas/issues/38).

    **What it delivers:** Management login and sensitive actions enforce session expiry, origin checks, administrative MFA and step-up.

14. **T14 — [Issue and revoke a scoped service credential from the console](https://github.com/nmt-solutions/nmt-paas/issues/40)** — [local detail](issues/14-issue-and-revoke-a-scoped-service-credential-from-the-console.md)

    **Blocked by:** [#39](https://github.com/nmt-solutions/nmt-paas/issues/39).

    **What it delivers:** An owner issues a bounded service client credential, inspects its scope/last use, and revokes further access.

15. **T15 — [Deny cross-account project and deployment actions](https://github.com/nmt-solutions/nmt-paas/issues/41)** — [local detail](issues/15-deny-cross-account-project-and-deployment-actions.md)

    **Blocked by:** [#40](https://github.com/nmt-solutions/nmt-paas/issues/40).

    **What it delivers:** Owners can inspect or mutate their own projects/deployments while forged foreign IDs fail in both immediate and delayed operations.

16. **T16 — [Create unlimited optional project and service definitions](https://github.com/nmt-solutions/nmt-paas/issues/42)** — [local detail](issues/16-create-unlimited-optional-project-and-service-definitions.md)

    **Blocked by:** [#41](https://github.com/nmt-solutions/nmt-paas/issues/41).

    **What it delivers:** An owner creates empty or optional-service projects beyond former count caps without extra fees or CU grants.

17. **T17 — [Choose a production service's deployed branch](https://github.com/nmt-solutions/nmt-paas/issues/43)** — [local detail](issues/17-choose-a-production-service-s-deployed-branch.md)

    **Blocked by:** [#42](https://github.com/nmt-solutions/nmt-paas/issues/42).

    **What it delivers:** An owner selects the default or another repository branch for the project's single production environment.

18. **T18 — [Save independent hardware choices from the validated catalog](https://github.com/nmt-solutions/nmt-paas/issues/44)** — [local detail](issues/18-save-independent-hardware-choices-from-the-validated-catalog.md)

    **Blocked by:** [#43](https://github.com/nmt-solutions/nmt-paas/issues/43).

    **What it delivers:** Each resource saves its own entitled CPU/RAM/data choice while the console rejects unsupported profiles and aggregate-limit violations.

19. **T19 — [Retry a deployment request and recover the same operation](https://github.com/nmt-solutions/nmt-paas/issues/45)** — [local detail](issues/19-retry-a-deployment-request-and-recover-the-same-operation.md)

    **Blocked by:** [#44](https://github.com/nmt-solutions/nmt-paas/issues/44).

    **What it delivers:** A repeated management request returns one durable operation whose visible status survives worker or process restarts.

20. **T20 — [Create and update an encrypted scoped secret](https://github.com/nmt-solutions/nmt-paas/issues/46)** — [local detail](issues/20-create-and-update-an-encrypted-scoped-secret.md)

    **Blocked by:** [#45](https://github.com/nmt-solutions/nmt-paas/issues/45).

    **What it delivers:** An owner manages a versioned secret whose stored ciphertext is bound to its project/service/environment and authorized consumers.

21. **T21 — [Classify public configuration and private secret consumers](https://github.com/nmt-solutions/nmt-paas/issues/47)** — [local detail](issues/21-classify-public-configuration-and-private-secret-consumers.md)

    **Blocked by:** [#46](https://github.com/nmt-solutions/nmt-paas/issues/46).

    **What it delivers:** The console distinguishes public frontend values, build credentials and server/job/runtime secrets and saves explicit consumer bindings.

22. **T22 — [Rotate secret keys and revoke affected consumers](https://github.com/nmt-solutions/nmt-paas/issues/48)** — [local detail](issues/22-rotate-secret-keys-and-revoke-affected-consumers.md)

    **Blocked by:** [#47](https://github.com/nmt-solutions/nmt-paas/issues/47).

    **What it delivers:** An owner rotates or revokes a secret/key version, sees affected consumers and recovers encrypted state without restoring revoked authority.

23. **T23 — [Inspect and stop an owned runtime through scoped node authority](https://github.com/nmt-solutions/nmt-paas/issues/49)** — [local detail](issues/23-inspect-and-stop-an-owned-runtime-through-scoped-node-authority.md)

    **Blocked by:** [#48](https://github.com/nmt-solutions/nmt-paas/issues/48).

    **What it delivers:** An operator controls an owned test runtime through the private restricted node contract and sees its operation result in the console.

24. **T24 — [Enroll a verified node and revoke its capacity advertisement](https://github.com/nmt-solutions/nmt-paas/issues/50)** — [local detail](issues/24-enroll-a-verified-node-and-revoke-its-capacity-advertisement.md)

    **Blocked by:** [#49](https://github.com/nmt-solutions/nmt-paas/issues/49).

    **What it delivers:** An operator enrolls an owned host through single-use bootstrap and sees only verified capacity advertised.

25. **T25 — [Reserve hardware or show a bounded capacity wait](https://github.com/nmt-solutions/nmt-paas/issues/51)** — [local detail](issues/25-reserve-hardware-or-show-a-bounded-capacity-wait.md)

    **Blocked by:** [#50](https://github.com/nmt-solutions/nmt-paas/issues/50).

    **What it delivers:** A resource start request reserves its workload plus measured overhead or visibly waits/rejects when account or host capacity is unavailable.

26. **T26 — [Run an owned execution in an independent Kata VM](https://github.com/nmt-solutions/nmt-paas/issues/52)** — [local detail](issues/26-run-an-owned-execution-in-an-independent-kata-vm.md)

    **Blocked by:** [#51](https://github.com/nmt-solutions/nmt-paas/issues/51).

    **What it delivers:** The console starts and inspects a bounded execution with its own VM, hardware limits, credential and volume identity.

27. **T27 — [Connect one private service binding and deny foreign routes](https://github.com/nmt-solutions/nmt-paas/issues/53)** — [local detail](issues/27-connect-one-private-service-binding-and-deny-foreign-routes.md)

    **Blocked by:** [#52](https://github.com/nmt-solutions/nmt-paas/issues/52).

    **What it delivers:** An owner enables one explicit project-private connection while protected and other-project networks remain unreachable.

28. **T28 — [Attach a verified HTTPS domain and reject unsafe destinations](https://github.com/nmt-solutions/nmt-paas/issues/54)** — [local detail](issues/28-attach-a-verified-https-domain-and-reject-unsafe-destinations.md)

    **Blocked by:** [#53](https://github.com/nmt-solutions/nmt-paas/issues/53).

    **What it delivers:** An owner binds a verified domain to a service and sees safe routing without access to reserved management origins or SSRF targets.

29. **T29 — [Expose recovery-required state after uncertain termination](https://github.com/nmt-solutions/nmt-paas/issues/55)** — [local detail](issues/29-expose-recovery-required-state-after-uncertain-termination.md)

    **Blocked by:** [#54](https://github.com/nmt-solutions/nmt-paas/issues/54).

    **What it delivers:** After a partition or lost stop acknowledgment, the console preserves an execution's reservation until termination or fencing is proven.

30. **T30 — [Build a selected commit and run its resulting image](https://github.com/nmt-solutions/nmt-paas/issues/56)** — [local detail](issues/30-build-a-selected-commit-and-run-its-resulting-image.md)

    **Blocked by:** [#55](https://github.com/nmt-solutions/nmt-paas/issues/55).

    **What it delivers:** An owner requests one source release and sees its code build in a disposable VM, then serve from the resulting immutable image.

31. **T31 — [Publish images without retaining platform build credentials](https://github.com/nmt-solutions/nmt-paas/issues/57)** — [local detail](issues/31-publish-images-without-retaining-platform-build-credentials.md)

    **Blocked by:** [#56](https://github.com/nmt-solutions/nmt-paas/issues/56).

    **What it delivers:** A release uses authorized source/build secrets and trusted digest publication while its provenance and safety outcome are visible.

32. **T32 — [Apply releases through one warning and force flow](https://github.com/nmt-solutions/nmt-paas/issues/58)** — [local detail](issues/32-apply-releases-through-one-warning-and-force-flow.md)

    **Blocked by:** [#57](https://github.com/nmt-solutions/nmt-paas/issues/57).

    **What it delivers:** The same publish/apply operation shows warnings and explicit force acknowledgment in the console and its supported CLI contract.

33. **T33 — [Automatically release deployed-branch pushes without stale promotion](https://github.com/nmt-solutions/nmt-paas/issues/59)** — [local detail](issues/33-automatically-release-deployed-branch-pushes-without-stale-promotion.md)

    **Blocked by:** [#58](https://github.com/nmt-solutions/nmt-paas/issues/58).

    **What it delivers:** A signed source push requests a quota-checked release and the console tracks coalesced commits without old completions replacing newer production.

34. **T34 — [Promote only ready releases and preserve truthful rollback state](https://github.com/nmt-solutions/nmt-paas/issues/60)** — [local detail](issues/34-promote-only-ready-releases-and-preserve-truthful-rollback-state.md)

    **Blocked by:** [#59](https://github.com/nmt-solutions/nmt-paas/issues/59).

    **What it delivers:** The console promotes a ready replacement and retains the previous serving version when readiness fails.

35. **T35 — [Start, stop and restart one service independently](https://github.com/nmt-solutions/nmt-paas/issues/61)** — [local detail](issues/35-start-stop-and-restart-one-service-independently.md)

    **Blocked by:** [#60](https://github.com/nmt-solutions/nmt-paas/issues/60).

    **What it delivers:** An owner controls one service's desired state while sibling services and retained data remain unchanged.

36. **T36 — [Resize an app without changing its siblings](https://github.com/nmt-solutions/nmt-paas/issues/62)** — [local detail](issues/36-resize-an-app-without-changing-its-siblings.md)

    **Blocked by:** [#61](https://github.com/nmt-solutions/nmt-paas/issues/61).

    **What it delivers:** An owner selects an entitled app profile and observes a controlled replacement using only that app's new hardware.

37. **T37 — [Retire an owned service and recover partial cleanup](https://github.com/nmt-solutions/nmt-paas/issues/63)** — [local detail](issues/37-retire-an-owned-service-and-recover-partial-cleanup.md)

    **Blocked by:** [#62](https://github.com/nmt-solutions/nmt-paas/issues/62).

    **What it delivers:** An owner retires one service and sees idempotent cleanup or a recoverable partial failure without deleting sibling resources.

38. **T38 — [Operate frontend and backend as independent services](https://github.com/nmt-solutions/nmt-paas/issues/64)** — [local detail](issues/38-operate-frontend-and-backend-as-independent-services.md)

    **Blocked by:** [#63](https://github.com/nmt-solutions/nmt-paas/issues/63).

    **What it delivers:** Frontend-only, backend-only and combined projects retain separate source, commands, ports, secrets, domains and hardware.

39. **T39 — [Provision PostgreSQL with private and explicitly enabled external access](https://github.com/nmt-solutions/nmt-paas/issues/65)** — [local detail](issues/39-provision-postgresql-with-private-and-explicitly-enabled-external-access.md)

    **Blocked by:** [#64](https://github.com/nmt-solutions/nmt-paas/issues/64).

    **What it delivers:** A database-only project provisions an owned PostgreSQL instance, private binding and protected credentials, with optional public TLS/IP-allowlisted access.

40. **T40 — [Enforce usable PostgreSQL storage without consuming its system reserve](https://github.com/nmt-solutions/nmt-paas/issues/66)** — [local detail](issues/40-enforce-usable-postgresql-storage-without-consuming-its-system-reserve.md)

    **Blocked by:** [#65](https://github.com/nmt-solutions/nmt-paas/issues/65).

    **What it delivers:** The database console shows truthful customer data usage and safe growth rejection while protected system/WAL space remains available.

41. **T41 — [Suspend idle PostgreSQL and wake its stable endpoint](https://github.com/nmt-solutions/nmt-paas/issues/67)** — [local detail](issues/41-suspend-idle-postgresql-and-wake-its-stable-endpoint.md)

    **Blocked by:** [#66](https://github.com/nmt-solutions/nmt-paas/issues/66).

    **What it delivers:** An eligible idle database stops compute and wakes on the next connection while manual, quota and administrative stops remain stopped.

42. **T42 — [Resize and autoscale PostgreSQL within validated profile limits](https://github.com/nmt-solutions/nmt-paas/issues/68)** — [local detail](issues/42-resize-and-autoscale-postgresql-within-validated-profile-limits.md)

    **Blocked by:** [#67](https://github.com/nmt-solutions/nmt-paas/issues/67).

    **What it delivers:** An owner chooses fixed or bounded autoscaling PG sizes and observes a fenced replacement with accurate hardware/status.

43. **T43 — [Create an encrypted PostgreSQL backup and bounded snapshot](https://github.com/nmt-solutions/nmt-paas/issues/69)** — [local detail](issues/43-create-an-encrypted-postgresql-backup-and-bounded-snapshot.md)

    **Blocked by:** [#68](https://github.com/nmt-solutions/nmt-paas/issues/68).

    **What it delivers:** An owner sees a verified consistent backup/snapshot with owned encrypted storage, retention and degraded-space status.

44. **T44 — [Retain WAL and display the available point-in-time restore window](https://github.com/nmt-solutions/nmt-paas/issues/70)** — [local detail](issues/44-retain-wal-and-display-the-available-point-in-time-restore-window.md)

    **Blocked by:** [#69](https://github.com/nmt-solutions/nmt-paas/issues/69).

    **What it delivers:** The database UI shows an actually recoverable history window backed by a base backup and continuous WAL archive.

45. **T45 — [Restore PostgreSQL to an admitted owned target](https://github.com/nmt-solutions/nmt-paas/issues/71)** — [local detail](issues/45-restore-postgresql-to-an-admitted-owned-target.md)

    **Blocked by:** [#70](https://github.com/nmt-solutions/nmt-paas/issues/70).

    **What it delivers:** An owner selects a restore point and receives a verified restored database without touching another project's data or reviving an old writer.

46. **T46 — [Upgrade a PostgreSQL engine through a controlled operation](https://github.com/nmt-solutions/nmt-paas/issues/72)** — [local detail](issues/46-upgrade-a-postgresql-engine-through-a-controlled-operation.md)

    **Blocked by:** [#71](https://github.com/nmt-solutions/nmt-paas/issues/71).

    **What it delivers:** An owner applies a supported engine upgrade and sees verified data, connection and rollback/recovery outcomes.

47. **T47 — [Preserve PostgreSQL data during stop and quota exhaustion](https://github.com/nmt-solutions/nmt-paas/issues/73)** — [local detail](issues/47-preserve-postgresql-data-during-stop-and-quota-exhaustion.md)

    **Blocked by:** [#72](https://github.com/nmt-solutions/nmt-paas/issues/72).

    **What it delivers:** A stopped or quota-suspended database closes compute safely while its volume, backups and explicit deletion controls remain available.

48. **T48 — [Register ordinary JavaScript and TypeScript task modules](https://github.com/nmt-solutions/nmt-paas/issues/74)** — [local detail](issues/48-register-ordinary-javascript-and-typescript-task-modules.md)

    **Blocked by:** [#73](https://github.com/nmt-solutions/nmt-paas/issues/73).

    **What it delivers:** An owner registers a job service from ordinary JS/TS and sees validated task names, resources and serialization contracts.

49. **T49 — [Publish immutable job releases without moving existing runs](https://github.com/nmt-solutions/nmt-paas/issues/75)** — [local detail](issues/49-publish-immutable-job-releases-without-moving-existing-runs.md)

    **Blocked by:** [#74](https://github.com/nmt-solutions/nmt-paas/issues/74).

    **What it delivers:** The console publishes a new immutable task implementation and shows distinct release/source/digest identities.

50. **T50 — [Submit one durable idempotent task run from the console](https://github.com/nmt-solutions/nmt-paas/issues/76)** — [local detail](issues/50-submit-one-durable-idempotent-task-run-from-the-console.md)

    **Blocked by:** [#75](https://github.com/nmt-solutions/nmt-paas/issues/75).

    **What it delivers:** A task submission returns one accepted run identity, queues it durably and rejects duplicate/conflicting or oversized requests correctly.

51. **T51 — [Execute a queued run and display its result](https://github.com/nmt-solutions/nmt-paas/issues/77)** — [local detail](issues/51-execute-a-queued-run-and-display-its-result.md)

    **Blocked by:** [#76](https://github.com/nmt-solutions/nmt-paas/issues/76).

    **What it delivers:** An accepted task is claimed once with current execution authority, runs in its own VM and exposes the result in the console.

52. **T52 — [Retry only declared-safe tasks with bounded policy](https://github.com/nmt-solutions/nmt-paas/issues/78)** — [local detail](issues/52-retry-only-declared-safe-tasks-with-bounded-policy.md)

    **Blocked by:** [#77](https://github.com/nmt-solutions/nmt-paas/issues/77).

    **What it delivers:** The task UI shows an allowed retry timeline and refuses automatic replay of unsafe interrupted work.

53. **T53 — [Schedule minute-resolution tasks without catch-up bursts](https://github.com/nmt-solutions/nmt-paas/issues/79)** — [local detail](issues/53-schedule-minute-resolution-tasks-without-catch-up-bursts.md)

    **Blocked by:** [#78](https://github.com/nmt-solutions/nmt-paas/issues/78).

    **What it delivers:** An owner saves a schedule and sees deduplicated future occurrences run against the newest successful eligible release.

54. **T54 — [Checkpoint a task, release hardware and resume the handler](https://github.com/nmt-solutions/nmt-paas/issues/80)** — [local detail](issues/54-checkpoint-a-task-release-hardware-and-resume-the-handler.md)

    **Blocked by:** [#79](https://github.com/nmt-solutions/nmt-paas/issues/79).

    **What it delivers:** A task durably waits with serializable progress, releases billed runtime resources and later restarts the pinned handler from its checkpoint.

55. **T55 — [Cancel tasks and enforce absolute run deadlines](https://github.com/nmt-solutions/nmt-paas/issues/81)** — [local detail](issues/55-cancel-tasks-and-enforce-absolute-run-deadlines.md)

    **Blocked by:** [#80](https://github.com/nmt-solutions/nmt-paas/issues/80).

    **What it delivers:** An owner cancels queued/running/waiting work and sees bounded termination or recovery-required state.

56. **T56 — [Recover mandatory task cleanup independently of customer code](https://github.com/nmt-solutions/nmt-paas/issues/82)** — [local detail](issues/56-recover-mandatory-task-cleanup-independently-of-customer-code.md)

    **Blocked by:** [#81](https://github.com/nmt-solutions/nmt-paas/issues/81).

    **What it delivers:** The task UI shows cleanup progress surviving crashes even when customer hooks cannot run.

57. **T57 — [Run bounded failure and cancellation hooks as separate attempts](https://github.com/nmt-solutions/nmt-paas/issues/83)** — [local detail](issues/57-run-bounded-failure-and-cancellation-hooks-as-separate-attempts.md)

    **Blocked by:** [#82](https://github.com/nmt-solutions/nmt-paas/issues/82).

    **What it delivers:** A task author registers failure/cancel hooks and sees their separately tracked outcomes without controlling NMT cleanup.

58. **T58 — [Hold older task attempts after a new job release](https://github.com/nmt-solutions/nmt-paas/issues/84)** — [local detail](issues/58-hold-older-task-attempts-after-a-new-job-release.md)

    **Blocked by:** [#83](https://github.com/nmt-solutions/nmt-paas/issues/83).

    **What it delivers:** A new job release pauses future starts/retries/checkpoint resumptions of affected older runs and shows a compatibility-review notice.

59. **T59 — [Hold task versions when their linked backend changes](https://github.com/nmt-solutions/nmt-paas/issues/85)** — [local detail](issues/59-hold-task-versions-when-their-linked-backend-changes.md)

    **Blocked by:** [#84](https://github.com/nmt-solutions/nmt-paas/issues/84).

    **What it delivers:** An owner declares an API dependency and sees affected job versions held after the linked backend release.

60. **T60 — [Resume reviewed compatibility holds and flag external changes](https://github.com/nmt-solutions/nmt-paas/issues/86)** — [local detail](issues/60-resume-reviewed-compatibility-holds-and-flag-external-changes.md)

    **Blocked by:** [#85](https://github.com/nmt-solutions/nmt-paas/issues/85).

    **What it delivers:** An owner explicitly acknowledges one held release against current dependencies or manually flags an external API compatibility change.

61. **T61 — [Run a task in isolated local development](https://github.com/nmt-solutions/nmt-paas/issues/87)** — [local detail](issues/61-run-a-task-in-isolated-local-development.md)

    **Blocked by:** [#86](https://github.com/nmt-solutions/nmt-paas/issues/86).

    **What it delivers:** An author exercises ordinary customer task modules locally using separate state and credentials visible as development execution.

62. **T62 — [Coordinate task execution through provider replicas](https://github.com/nmt-solutions/nmt-paas/issues/88)** — [local detail](issues/62-coordinate-task-execution-through-provider-replicas.md)

    **Blocked by:** [#87](https://github.com/nmt-solutions/nmt-paas/issues/87).

    **What it delivers:** Two provider/worker replicas accept and claim durable task work without duplicating authority or unsafe attempts.

63. **T63 — [Explore task attempts, checkpoints, results and hooks](https://github.com/nmt-solutions/nmt-paas/issues/89)** — [local detail](issues/63-explore-task-attempts-checkpoints-results-and-hooks.md)

    **Blocked by:** [#88](https://github.com/nmt-solutions/nmt-paas/issues/88).

    **What it delivers:** The run console exposes bounded authorized diagnostics and actionable hold/retry/deadline state.

64. **T64 — [Reconcile one CU-hour ledger across all workload types](https://github.com/nmt-solutions/nmt-paas/issues/90)** — [local detail](issues/64-reconcile-one-cu-hour-ledger-across-all-workload-types.md)

    **Blocked by:** [#89](https://github.com/nmt-solutions/nmt-paas/issues/89).

    **What it delivers:** The account usage view reconciles exact resource-attributed compute from every project, including idle runtimes, builds, tasks and hooks.

65. **T65 — [Reserve account allowance safely across concurrent workers](https://github.com/nmt-solutions/nmt-paas/issues/91)** — [local detail](issues/65-reserve-account-allowance-safely-across-concurrent-workers.md)

    **Blocked by:** [#90](https://github.com/nmt-solutions/nmt-paas/issues/90).

    **What it delivers:** Concurrent workload starts cannot overspend or duplicate consumption of the shared account pool.

66. **T66 — [Suspend all account compute when allowance runs out](https://github.com/nmt-solutions/nmt-paas/issues/92)** — [local detail](issues/66-suspend-all-account-compute-when-allowance-runs-out.md)

    **Blocked by:** [#91](https://github.com/nmt-solutions/nmt-paas/issues/91).

    **What it delivers:** At zero allowance, FE/BE/DB/build compute stops and tasks/hooks pause or cancel according to policy while account management remains usable.

67. **T67 — [Resume eligible desired-running work after allowance returns](https://github.com/nmt-solutions/nmt-paas/issues/93)** — [local detail](issues/67-resume-eligible-desired-running-work-after-allowance-returns.md)

    **Blocked by:** [#92](https://github.com/nmt-solutions/nmt-paas/issues/92).

    **What it delivers:** A reset or purchase restores desired-running resources in dependency order without reviving manually stopped, expired or compatibility-held work.

68. **T68 — [Apply UTC resets and preserve purchased-extension terms](https://github.com/nmt-solutions/nmt-paas/issues/94)** — [local detail](issues/68-apply-utc-resets-and-preserve-purchased-extension-terms.md)

    **Blocked by:** [#93](https://github.com/nmt-solutions/nmt-paas/issues/93).

    **What it delivers:** The account view reports included/purchased allowance, exact reset/expiry and the carry-forward terms recorded at purchase.

69. **T69 — [Review an exact INR plan or CU-extension quote](https://github.com/nmt-solutions/nmt-paas/issues/95)** — [local detail](issues/69-review-an-exact-inr-plan-or-cu-extension-quote.md)

    **Blocked by:** [#94](https://github.com/nmt-solutions/nmt-paas/issues/94).

    **What it delivers:** An owner previews the current-period amount, future renewal consent and added allowance before checkout.

70. **T70 — [Capture one Razorpay payment and grant allowance once](https://github.com/nmt-solutions/nmt-paas/issues/96)** — [local detail](issues/70-capture-one-razorpay-payment-and-grant-allowance-once.md)

    **Blocked by:** [#95](https://github.com/nmt-solutions/nmt-paas/issues/95).

    **What it delivers:** A verified captured Order adds the correct entitlement to the account while duplicate or forged events cannot create another grant.

71. **T71 — [Start a prorated paid period with explicit future renewal consent](https://github.com/nmt-solutions/nmt-paas/issues/97)** — [local detail](issues/71-start-a-prorated-paid-period-with-explicit-future-renewal-consent.md)

    **Blocked by:** [#96](https://github.com/nmt-solutions/nmt-paas/issues/96).

    **What it delivers:** A Free owner pays for the remaining period and separately authorizes a fixed monthly renewal beginning at the next UTC boundary.

72. **T72 — [Upgrade a plan using safe replacement-mandate handoff](https://github.com/nmt-solutions/nmt-paas/issues/98)** — [local detail](issues/72-upgrade-a-plan-using-safe-replacement-mandate-handoff.md)

    **Blocked by:** [#97](https://github.com/nmt-solutions/nmt-paas/issues/97).

    **What it delivers:** A paid owner upgrades immediately without two intended renewal collectors or duplicated current-period allowance.

73. **T73 — [Schedule downgrade or cancellation for the next period](https://github.com/nmt-solutions/nmt-paas/issues/99)** — [local detail](issues/73-schedule-downgrade-or-cancellation-for-the-next-period.md)

    **Blocked by:** [#98](https://github.com/nmt-solutions/nmt-paas/issues/98).

    **What it delivers:** An owner sees next-period downgrade/cancellation while current rights remain accurate and retained data is never shrunk automatically.

74. **T74 — [Reconcile 48-hour renewal-only grace without duplicate grants](https://github.com/nmt-solutions/nmt-paas/issues/100)** — [local detail](issues/74-reconcile-48-hour-renewal-only-grace-without-duplicate-grants.md)

    **Blocked by:** [#99](https://github.com/nmt-solutions/nmt-paas/issues/99).

    **What it delivers:** An eligible renewal can temporarily continue at prior-tier limits while the UI truthfully reports pending collection and later settlement or fallback.

75. **T75 — [Explain account usage, limits and billing state in one view](https://github.com/nmt-solutions/nmt-paas/issues/101)** — [local detail](issues/75-explain-account-usage-limits-and-billing-state-in-one-view.md)

    **Blocked by:** [#100](https://github.com/nmt-solutions/nmt-paas/issues/100).

    **What it delivers:** An owner drills from account totals into project/resource usage and sees reset/expiry, hardware eligibility, queued capacity and purchase/renewal state.

76. **T76 — [Deliver durable owner notifications and show delivery failures](https://github.com/nmt-solutions/nmt-paas/issues/102)** — [local detail](issues/76-deliver-durable-owner-notifications-and-show-delivery-failures.md)

    **Blocked by:** [#101](https://github.com/nmt-solutions/nmt-paas/issues/101).

    **What it delivers:** Release/compatibility/quota/operational notices survive restarts and remain actionable in the UI even if email bounces.

77. **T77 — [Upload and download private bounded artifacts through the gateway](https://github.com/nmt-solutions/nmt-paas/issues/103)** — [local detail](issues/77-upload-and-download-private-bounded-artifacts-through-the-gateway.md)

    **Blocked by:** [#102](https://github.com/nmt-solutions/nmt-paas/issues/102).

    **What it delivers:** An authorized owner/execution stores or retrieves a verified artifact/result/backup without public bucket access or parent credentials.

78. **T78 — [Preview and run reference-aware image cleanup](https://github.com/nmt-solutions/nmt-paas/issues/104)** — [local detail](issues/78-preview-and-run-reference-aware-image-cleanup.md)

    **Blocked by:** [#103](https://github.com/nmt-solutions/nmt-paas/issues/103).

    **What it delivers:** An operator removes only unreferenced owned registry content while pinned runs, current releases and rollback records retain their images.

79. **T79 — [Expire retained task objects without breaking active runs](https://github.com/nmt-solutions/nmt-paas/issues/105)** — [local detail](issues/79-expire-retained-task-objects-without-breaking-active-runs.md)

    **Blocked by:** [#104](https://github.com/nmt-solutions/nmt-paas/issues/104).

    **What it delivers:** Owners see bounded retention and expired results while active accepted work retains required payloads/checkpoints.

80. **T80 — [Enforce storage and public-transfer exhaustion locally](https://github.com/nmt-solutions/nmt-paas/issues/106)** — [local detail](issues/80-enforce-storage-and-public-transfer-exhaustion-locally.md)

    **Blocked by:** [#105](https://github.com/nmt-solutions/nmt-paas/issues/105).

    **What it delivers:** An affected resource or traffic path reports its limit while unrelated account resources remain available.

81. **T81 — [Add another private workload node and place owned work](https://github.com/nmt-solutions/nmt-paas/issues/107)** — [local detail](issues/81-add-another-private-workload-node-and-place-owned-work.md)

    **Blocked by:** [#106](https://github.com/nmt-solutions/nmt-paas/issues/106).

    **What it delivers:** An operator enrolls a second eligible node and sees work placed on verified capacity without customer task-code changes.

82. **T82 — [Recover from node loss or revocation without duplicate authority](https://github.com/nmt-solutions/nmt-paas/issues/108)** — [local detail](issues/82-recover-from-node-loss-or-revocation-without-duplicate-authority.md)

    **Blocked by:** [#107](https://github.com/nmt-solutions/nmt-paas/issues/107).

    **What it delivers:** The console reports node loss/revocation and recovers only work whose old execution is conclusively terminated or fenced.

83. **T83 — [Enable provisioning only for an approved pool and budget](https://github.com/nmt-solutions/nmt-paas/issues/109)** — [local detail](issues/83-enable-provisioning-only-for-an-approved-pool-and-budget.md)

    **Blocked by:** [#108](https://github.com/nmt-solutions/nmt-paas/issues/108).

    **What it delivers:** An operator explicitly enables a bounded resource pool; otherwise workload demand waits or reports capacity failure without provisioning.

84. **T84 — [Bootstrap an approved existing host through a durable operation](https://github.com/nmt-solutions/nmt-paas/issues/110)** — [local detail](issues/84-bootstrap-an-approved-existing-host-through-a-durable-operation.md)

    **Blocked by:** [#109](https://github.com/nmt-solutions/nmt-paas/issues/109).

    **What it delivers:** An operator adds an approved existing machine and sees one reconciled bootstrap/enrollment result after retries or lost responses.

85. **T85 — [Provision one approved MAAS ephemeral machine](https://github.com/nmt-solutions/nmt-paas/issues/111)** — [local detail](issues/85-provision-one-approved-maas-ephemeral-machine.md)

    **Blocked by:** [#110](https://github.com/nmt-solutions/nmt-paas/issues/110).

    **What it delivers:** A policy-approved request allocates, deploys and enrolls one MAAS worker while uncertain responses converge on the intended machine.

86. **T86 — [Drain and retire an ephemeral node without losing data](https://github.com/nmt-solutions/nmt-paas/issues/112)** — [local detail](issues/86-drain-and-retire-an-ephemeral-node-without-losing-data.md)

    **Blocked by:** [#111](https://github.com/nmt-solutions/nmt-paas/issues/111).

    **What it delivers:** An operator drains owned work, proves stop/fencing, revokes identity and verifies sanitization before releasing an approved ephemeral machine.

87. **T87 — [Verify supported CLI and SDK actions against console state](https://github.com/nmt-solutions/nmt-paas/issues/113)** — [local detail](issues/87-verify-supported-cli-and-sdk-actions-against-console-state.md)

    **Blocked by:** [#112](https://github.com/nmt-solutions/nmt-paas/issues/112).

    **What it delivers:** An owner's supported CLI/SDK publication and task actions produce the same domain outcomes, warnings and status visible in the console.

88. **T88 — [Inspect a bounded audit trail and degraded operations](https://github.com/nmt-solutions/nmt-paas/issues/114)** — [local detail](issues/88-inspect-a-bounded-audit-trail-and-degraded-operations.md)

    **Blocked by:** [#113](https://github.com/nmt-solutions/nmt-paas/issues/113).

    **What it delivers:** An administrator filters ownership-scoped audit records and identifies degraded runtime, quota, provisioning, backup or notification state.

89. **T89 — [Restore control-plane state without resurrecting stale authority](https://github.com/nmt-solutions/nmt-paas/issues/115)** — [local detail](issues/89-restore-control-plane-state-without-resurrecting-stale-authority.md)

    **Blocked by:** [#114](https://github.com/nmt-solutions/nmt-paas/issues/114).

    **What it delivers:** An operator restores platform state and sees live resources, accepted work and payment/outbox state reconciled safely.

90. **T90 — [Migrate remaining identity and project flows to Effect](https://github.com/nmt-solutions/nmt-paas/issues/116)** — [local detail](issues/90-migrate-remaining-identity-and-project-flows-to-effect.md)

    **Blocked by:** [#115](https://github.com/nmt-solutions/nmt-paas/issues/115).

    **What it delivers:** Existing sign-in, project and repository-import journeys preserve their behavior while remaining active server workflows use scoped Effect services.

91. **T91 — [Migrate remaining deployment and runtime-management flows to Effect](https://github.com/nmt-solutions/nmt-paas/issues/117)** — [local detail](issues/91-migrate-remaining-deployment-and-runtime-management-flows-to-effect.md)

    **Blocked by:** [#116](https://github.com/nmt-solutions/nmt-paas/issues/116).

    **What it delivers:** Existing deployment, log and retirement console journeys preserve public contracts while remaining active server handlers use Effect.

92. **T92 — [Migrate remaining worker, task and provider workflows to Effect](https://github.com/nmt-solutions/nmt-paas/issues/118)** — [local detail](issues/92-migrate-remaining-worker-task-and-provider-workflows-to-effect.md)

    **Blocked by:** [#117](https://github.com/nmt-solutions/nmt-paas/issues/117).

    **What it delivers:** Background deployment/task/provisioning/notification/payment work preserves visible outcomes while remaining server-side effects use scoped Effect programs.

93. **T93 — [Remove obsolete server paths after caller migration is verified](https://github.com/nmt-solutions/nmt-paas/issues/119)** — [local detail](issues/93-remove-obsolete-server-paths-after-caller-migration-is-verified.md)

    **Blocked by:** [#118](https://github.com/nmt-solutions/nmt-paas/issues/118).

    **What it delivers:** The platform has one supported active TypeScript server implementation model with no remaining legacy callers or duplicate execution paths.

94. **T94 — [Accept the complete browser and real-stack failure suite](https://github.com/nmt-solutions/nmt-paas/issues/120)** — [local detail](issues/94-accept-the-complete-browser-and-real-stack-failure-suite.md)

    **Blocked by:** [#119](https://github.com/nmt-solutions/nmt-paas/issues/119).

    **What it delivers:** A release engineer demonstrates every approved service combination and critical failure journey through the console and actual supported infrastructure.

95. **T95 — [Complete independent security and operational acceptance](https://github.com/nmt-solutions/nmt-paas/issues/121)** — [local detail](issues/95-complete-independent-security-and-operational-acceptance.md)

    **Blocked by:** [#120](https://github.com/nmt-solutions/nmt-paas/issues/120).

    **What it delivers:** Operators have reviewed findings, approved hardware/provider evidence and tested patching, incident, backup and recovery procedures.

96. **T96 — [Onboard the first consumer and enable the full production-only release](https://github.com/nmt-solutions/nmt-paas/issues/122)** — [local detail](issues/96-onboard-the-first-consumer-and-enable-the-full-production-only-release.md)

    **Blocked by:** [#121](https://github.com/nmt-solutions/nmt-paas/issues/121), [#27](https://github.com/nmt-solutions/nmt-paas/issues/27).

    **What it delivers:** A newly authenticated customer completes representative FE/BE/DB/Jobs/billing/provisioning journeys with ordinary JS/TS after every release gate passes.

## Source-story coverage

| Source story | Published tickets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0            | [T01 / #26](https://github.com/nmt-solutions/nmt-paas/issues/26)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 1            | [T02 / #29](https://github.com/nmt-solutions/nmt-paas/issues/29), [T03 / #30](https://github.com/nmt-solutions/nmt-paas/issues/30), [T04 / #31](https://github.com/nmt-solutions/nmt-paas/issues/31), [T05 / #32](https://github.com/nmt-solutions/nmt-paas/issues/32), [T06 / #33](https://github.com/nmt-solutions/nmt-paas/issues/33), [T07 / #34](https://github.com/nmt-solutions/nmt-paas/issues/34), [T08 / #35](https://github.com/nmt-solutions/nmt-paas/issues/35), [T09 / #27](https://github.com/nmt-solutions/nmt-paas/issues/27) |
| 2            | [T10 / #36](https://github.com/nmt-solutions/nmt-paas/issues/36)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 3            | [T11 / #37](https://github.com/nmt-solutions/nmt-paas/issues/37)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 4            | [T12 / #38](https://github.com/nmt-solutions/nmt-paas/issues/38)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 5            | [T13 / #39](https://github.com/nmt-solutions/nmt-paas/issues/39)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 6            | [T14 / #40](https://github.com/nmt-solutions/nmt-paas/issues/40)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 7            | [T15 / #41](https://github.com/nmt-solutions/nmt-paas/issues/41)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 8            | [T16 / #42](https://github.com/nmt-solutions/nmt-paas/issues/42)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 9            | [T17 / #43](https://github.com/nmt-solutions/nmt-paas/issues/43)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 10           | [T18 / #44](https://github.com/nmt-solutions/nmt-paas/issues/44)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 11           | [T18 / #44](https://github.com/nmt-solutions/nmt-paas/issues/44)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 12           | [T19 / #45](https://github.com/nmt-solutions/nmt-paas/issues/45)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 13           | [T20 / #46](https://github.com/nmt-solutions/nmt-paas/issues/46)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 14           | [T21 / #47](https://github.com/nmt-solutions/nmt-paas/issues/47)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 15           | [T22 / #48](https://github.com/nmt-solutions/nmt-paas/issues/48)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 16           | [T23 / #49](https://github.com/nmt-solutions/nmt-paas/issues/49)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 17           | [T24 / #50](https://github.com/nmt-solutions/nmt-paas/issues/50)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 18           | [T25 / #51](https://github.com/nmt-solutions/nmt-paas/issues/51)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 19           | [T26 / #52](https://github.com/nmt-solutions/nmt-paas/issues/52)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 20           | [T27 / #53](https://github.com/nmt-solutions/nmt-paas/issues/53)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 21           | [T28 / #54](https://github.com/nmt-solutions/nmt-paas/issues/54)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 22           | [T29 / #55](https://github.com/nmt-solutions/nmt-paas/issues/55)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 23           | [T30 / #56](https://github.com/nmt-solutions/nmt-paas/issues/56)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 24           | [T31 / #57](https://github.com/nmt-solutions/nmt-paas/issues/57)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 25           | [T32 / #58](https://github.com/nmt-solutions/nmt-paas/issues/58)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 26           | [T33 / #59](https://github.com/nmt-solutions/nmt-paas/issues/59)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 27           | [T34 / #60](https://github.com/nmt-solutions/nmt-paas/issues/60)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 28           | [T35 / #61](https://github.com/nmt-solutions/nmt-paas/issues/61), [T36 / #62](https://github.com/nmt-solutions/nmt-paas/issues/62), [T37 / #63](https://github.com/nmt-solutions/nmt-paas/issues/63)                                                                                                                                                                                                                                                                                                                                           |
| 29           | [T38 / #64](https://github.com/nmt-solutions/nmt-paas/issues/64)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 30           | [T39 / #65](https://github.com/nmt-solutions/nmt-paas/issues/65)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 31           | [T40 / #66](https://github.com/nmt-solutions/nmt-paas/issues/66)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 32           | [T41 / #67](https://github.com/nmt-solutions/nmt-paas/issues/67), [T42 / #68](https://github.com/nmt-solutions/nmt-paas/issues/68)                                                                                                                                                                                                                                                                                                                                                                                                             |
| 33           | [T43 / #69](https://github.com/nmt-solutions/nmt-paas/issues/69), [T44 / #70](https://github.com/nmt-solutions/nmt-paas/issues/70)                                                                                                                                                                                                                                                                                                                                                                                                             |
| 34           | [T45 / #71](https://github.com/nmt-solutions/nmt-paas/issues/71), [T46 / #72](https://github.com/nmt-solutions/nmt-paas/issues/72)                                                                                                                                                                                                                                                                                                                                                                                                             |
| 35           | [T47 / #73](https://github.com/nmt-solutions/nmt-paas/issues/73)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 36           | [T48 / #74](https://github.com/nmt-solutions/nmt-paas/issues/74)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 37           | [T49 / #75](https://github.com/nmt-solutions/nmt-paas/issues/75)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 38           | [T50 / #76](https://github.com/nmt-solutions/nmt-paas/issues/76)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 39           | [T51 / #77](https://github.com/nmt-solutions/nmt-paas/issues/77)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 40           | [T52 / #78](https://github.com/nmt-solutions/nmt-paas/issues/78)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 41           | [T53 / #79](https://github.com/nmt-solutions/nmt-paas/issues/79)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 42           | [T54 / #80](https://github.com/nmt-solutions/nmt-paas/issues/80)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 43           | [T55 / #81](https://github.com/nmt-solutions/nmt-paas/issues/81)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 44           | [T56 / #82](https://github.com/nmt-solutions/nmt-paas/issues/82)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 45           | [T57 / #83](https://github.com/nmt-solutions/nmt-paas/issues/83)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 46           | [T58 / #84](https://github.com/nmt-solutions/nmt-paas/issues/84)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 47           | [T59 / #85](https://github.com/nmt-solutions/nmt-paas/issues/85)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 48           | [T60 / #86](https://github.com/nmt-solutions/nmt-paas/issues/86)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 49           | [T61 / #87](https://github.com/nmt-solutions/nmt-paas/issues/87), [T62 / #88](https://github.com/nmt-solutions/nmt-paas/issues/88)                                                                                                                                                                                                                                                                                                                                                                                                             |
| 50           | [T63 / #89](https://github.com/nmt-solutions/nmt-paas/issues/89)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 51           | [T64 / #90](https://github.com/nmt-solutions/nmt-paas/issues/90)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 52           | [T65 / #91](https://github.com/nmt-solutions/nmt-paas/issues/91)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 53           | [T66 / #92](https://github.com/nmt-solutions/nmt-paas/issues/92)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 54           | [T67 / #93](https://github.com/nmt-solutions/nmt-paas/issues/93)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 55           | [T68 / #94](https://github.com/nmt-solutions/nmt-paas/issues/94)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 56           | [T69 / #95](https://github.com/nmt-solutions/nmt-paas/issues/95)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 57           | [T70 / #96](https://github.com/nmt-solutions/nmt-paas/issues/96)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 58           | [T71 / #97](https://github.com/nmt-solutions/nmt-paas/issues/97), [T72 / #98](https://github.com/nmt-solutions/nmt-paas/issues/98), [T73 / #99](https://github.com/nmt-solutions/nmt-paas/issues/99)                                                                                                                                                                                                                                                                                                                                           |
| 59           | [T74 / #100](https://github.com/nmt-solutions/nmt-paas/issues/100)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 60           | [T75 / #101](https://github.com/nmt-solutions/nmt-paas/issues/101)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 61           | [T76 / #102](https://github.com/nmt-solutions/nmt-paas/issues/102)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 62           | [T77 / #103](https://github.com/nmt-solutions/nmt-paas/issues/103)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 63           | [T78 / #104](https://github.com/nmt-solutions/nmt-paas/issues/104)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 64           | [T50 / #76](https://github.com/nmt-solutions/nmt-paas/issues/76), [T79 / #105](https://github.com/nmt-solutions/nmt-paas/issues/105), [T80 / #106](https://github.com/nmt-solutions/nmt-paas/issues/106)                                                                                                                                                                                                                                                                                                                                       |
| 65           | [T81 / #107](https://github.com/nmt-solutions/nmt-paas/issues/107), [T82 / #108](https://github.com/nmt-solutions/nmt-paas/issues/108)                                                                                                                                                                                                                                                                                                                                                                                                         |
| 66           | [T83 / #109](https://github.com/nmt-solutions/nmt-paas/issues/109)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 67           | [T84 / #110](https://github.com/nmt-solutions/nmt-paas/issues/110), [T85 / #111](https://github.com/nmt-solutions/nmt-paas/issues/111)                                                                                                                                                                                                                                                                                                                                                                                                         |
| 68           | [T86 / #112](https://github.com/nmt-solutions/nmt-paas/issues/112)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 69           | [T87 / #113](https://github.com/nmt-solutions/nmt-paas/issues/113)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 70           | [T88 / #114](https://github.com/nmt-solutions/nmt-paas/issues/114)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 71           | [T89 / #115](https://github.com/nmt-solutions/nmt-paas/issues/115)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 72           | [T90 / #116](https://github.com/nmt-solutions/nmt-paas/issues/116), [T91 / #117](https://github.com/nmt-solutions/nmt-paas/issues/117), [T92 / #118](https://github.com/nmt-solutions/nmt-paas/issues/118), [T93 / #119](https://github.com/nmt-solutions/nmt-paas/issues/119)                                                                                                                                                                                                                                                                 |
| 73           | [T94 / #120](https://github.com/nmt-solutions/nmt-paas/issues/120)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 74           | [T95 / #121](https://github.com/nmt-solutions/nmt-paas/issues/121)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 75           | [T96 / #122](https://github.com/nmt-solutions/nmt-paas/issues/122)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## Verified publication

- 96 native parent relationships and 96 ticket blocker sets checked.
- 94 new issue bodies/labels checked against the approved drafts.
- All source stories, POC coverage, titles, links and linear dependencies checked.
- Parent #28 title/body/state/labels and catalog comment unchanged.

## Current frontier

**2026-12-22.** Start [#36](https://github.com/nmt-solutions/nmt-paas/issues/36) with public execution disabled.
See the [validation decisions](../../docs/specs/story-1-agent-validation.md) for each capability.
The hardware and provider evidence is independent of the product ticket sequence.

## November validation history

Updated **2026-11-16 UTC**: [Story 0 #26](https://github.com/nmt-solutions/nmt-paas/issues/26)
remains closed. The supplied actual x86_64 host booted the pinned Kata stack;
the user accepted Ubuntu 26.04.1 LTS/kernel 7.0.0-43-generic as the tested
baseline, so P00/P01 and [#29](https://github.com/nmt-solutions/nmt-paas/issues/29)
are resolved. See the [current POC report](../../docs/poc/actual-host-poc-results-2026-11-16.md).
Core isolation/storage failures keep #27 open. The user requested resolving
BLOCKED integrations one at a time. P10/private R2 in #34 now passes after real
object/multipart/encrypted restore and separate private-bucket checks with
replacement credentials; owned cloud fixtures were removed. On **2026-11-17**,
the user explicitly left P14/private GHCR blocked; no further GHCR tests or scope
requests run until resumed. Extra token requests were stopped. P15's compatible
repository/branch/commit/source transport checks now pass using the existing
shared GitHub PAT. The user requires provider credential reuse, recorded in
`AGENTS.md`; additional App-key forms are stopped. Actual App authentication,
signed push, WorkOS sign-in and ingress retain their separate acceptance gates.
No full runtime/profile activation is approved by these prerequisite results.

Later on **2026-11-17**, saved WorkOS and host SSH references were recovered and
reused. Real WorkOS password/code, JWT, refresh and session-revocation primitives
now pass; real inbox/UI proof remains separate. The pinned-host SSH reuse check
also passed. The formerly missing Resend key was subsequently received securely
and P17 passed the real provider tests below. GHCR remains deferred.

P04's IPv6 startup race is now resolved: two fresh full allow/deny matrices
passed with a bounded assigned-address readiness barrier and all new fixtures
drained. P04 is PASS. Core P02/P03/P05/P07/P09 still prevent #27 completion.

The PID failure is now traced to two source propagation drops in the pinned Kata
4.3.1 runtime/agent path. A separately built and hashed candidate passed the real
128-task ceiling twice, including mixed actual root/UID-1000 children, 29 EAGAIN
denials per run and cgroup tamper denials. Installed Kata boot artifacts were
retained, and compiler/runtime/guest fixtures were drained. P03 stays FAIL until
candidate feature parity and all required workload/resource paths are accepted;
the catalog remains unchanged. No user BIOS or hardware action is needed for this
software correction.

P17 Resend now PASS: one securely received parent key verified the approved domain;
real compatibility-mail delivery and provider test bounce arrived as verified
signed events. Lost-response retry retained one email ID, changed-payload reuse
returned 409 and signature/timestamp negatives were denied. The agent-created
scoped key/webhook were removed and callback stopped; the shared parent key remains
usable. Razorpay's missing test-mode pair is being collected securely; GHCR stays
user-deferred and #27 remains open for the independent core failures. The Razorpay
Key ID form subsequently expired without a submission; its key pair is still
unavailable, and no live or test billing request was executed.

P15's signed repository-webhook component now also passes using the same GitHub
PAT: real signed push-test delivery matches the pinned main commit, actual provider
redelivery and changed-delivery-ID replay were deduplicated, tamper/signature
negatives denied403, and the temporary hook/callback were removed. No commit or
branch was created. P15 remains BLOCKED for actual App authentication and real
inbox/hosted UI. The saved Cloudflare token lists the approved zone/tunnels but
DNS records return403. The user explicitly left DNS/HTTPS blocked on 2026-11-17;
no further DNS probes, permission/key requests or mutations are authorized until
an explicit resume. Diagnostics enforce the deferral before credential/network
access. General continuation excludes deferred DNS/HTTPS and GHCR. The other
provider results and independent work retain their existing statuses.
