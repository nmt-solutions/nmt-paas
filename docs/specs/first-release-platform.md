## Problem Statement

An authenticated NMT user needs to organize and operate frontend, backend,
PostgreSQL and background-job services independently without paying per
project/app or maintaining separate compute budgets. The user must be able to
choose each resource's own CPU, RAM and storage, release ordinary customer
JavaScript/TypeScript, inspect failures, recover durable work, and upgrade one
account allowance shared across all projects.

The current implementation has project/app/deployment records, GitHub import,
deployment dispatch/publication/retirement, runtime logs, and TypeScript/Go
provider paths. It does not establish that the proposed isolated runtime,
managed PostgreSQL sizes, billing/provider combination or full Jobs/provisioning
vision works. Starting feature implementation before agent-driven validation of those
assumptions would encode unproven hardware and provider promises.

## Solution

Deliver the full approved production-only NMT platform in one first release:
optional independent FE/BE/DB/job services, isolated builds/runtimes/tasks,
durable Jobs, private artifacts/backups, account-wide metering and India/INR
billing, existing-host/MAAS capacity, and reviewed security/operations.

One WorkOS user account owns one plan and one shared CU-hour allowance across
every project and FE/BE/DB/build/task/customer-hook execution. Every tier permits
unlimited project/app/registered-job-service counts; each running resource
independently reserves its selected hardware and remains subject to account
compute, concurrency, storage, transfer and creation-rate limits.

**Story 0 is the human's access handoff only:** provide secure SSH or equivalent
access to one sample host. **Story 1 belongs to AI agents:** inspect hardware and
software, install permitted prerequisites, run the standalone POCs and collect
evidence. The human is not assigned test commands, installation or report writing.
Stories 2–75 follow in strict dependency order after the core validation gate.

The supplied host is the initial execution target, not an assumption of access
to paid provider accounts, more machines or arbitrary infrastructure spending.
Agents use the access/capabilities actually available, report exact blockers,
and keep untested larger profiles/provider integrations disabled until verified.
These stories are implementation increments, not separately releasable partial
products. **UI end-to-end journeys are the primary product acceptance boundary**,
as explicitly selected by the user; API/SDK/adapter tests support that boundary.

## User Stories

0. As the host owner, I want to provide secure SSH or equivalent access to one sample host, so that AI agents can perform the hardware and software POCs without me running test commands. **(Story 0; human)**

   **Depends on:** None; this is the initial human access handoff.

   **Acceptance:** Supply reachable host identity/access through a secure handoff and the permitted sample-host scope. The agent verifies connectivity and effective privileges. No manual test execution, software installation or evidence collection is assigned to the human.

1. As an implementation agent, I want to inspect the supplied host and drive the complete hardware/software POC checklist, so that later implementation relies on measured capabilities rather than assumptions. **(Story 1; agent)**

   **Depends on:** Story 0.

   **Acceptance:** After Story 0, inventory the host, install approved isolated test prerequisites, run core POCs, collect reproducible results and clean up owned fixtures. Block unsupported hardware and affected integrations precisely; never mark missing provider access or an untested larger profile as passing.

2. As a platform maintainer, I want to establish the threat model, trust boundaries, typed Effect conventions, and browser E2E harness, so that every subsequent change has an enforceable security contract. **(Story 2)**

   **Depends on:** Story 1.

   **Acceptance:** Cover authenticated UI entry points, negative authorization, deterministic clock/provider controls, scoped cleanup, and the approved catalog. Keep public workload admission disabled.

3. As a platform operator, I want to initialize fresh project/service data on a verified disposable NMT target, so that obsolete test resources cannot act on new records. **(Story 3)**

   **Depends on:** Story 2.

   **Acceptance:** Inventory immutable NMT identities, fence stale messages/runtimes/credentials, perform target-scoped cleanup, and prove unrelated host resources survive.

4. As an authenticated user, I want to have one account plan and compute allowance, so that all my projects share the same entitlement. **(Story 4)**

   **Depends on:** Story 3.

   **Acceptance:** WorkOS identity maps to one account ledger; Free is usable without an operator allowlist. Creating projects/apps cannot mint grants or reset usage.

5. As an administrator, I want to have protected sessions and sensitive-operation authentication, so that hosted customer code cannot acquire administration. **(Story 5)**

   **Depends on:** Story 4.

   **Acceptance:** UI verifies secure host-scoped sessions, expiry/revocation, CSRF/origin/CORS controls, separate management origin, administrative MFA and step-up.

6. As a service owner, I want to issue scoped expiring client and execution credentials, so that automation receives only the authority it needs. **(Story 6)**

   **Depends on:** Story 5.

   **Acceptance:** Exercise project/environment/service/operation scopes, rotation, revocation and last-use metadata; verification secrets and recoverable provider credentials use appropriate distinct storage.

7. As a project owner, I want to have ownership checked on every UI action and delayed operation, so that another account cannot access my resources. **(Story 7)**

   **Depends on:** Story 6.

   **Acceptance:** Alter resource IDs and replay stale work; deny foreign services, credentials, logs, results, volumes, backups and node operations, including pooled-connection/cache reuse.

8. As a user, I want to create unlimited projects and app/job-service definitions with optional services, so that I organize workloads without project-count billing. **(Story 8)**

   **Depends on:** Story 7.

   **Acceptance:** Test beyond former count caps with no per-project fee or CU grant; empty, FE-only, BE-only, DB-only, Jobs-only and mixed projects work; per-project FE/BE/DB singleton creation is transactional.

9. As a project owner, I want to have exactly one production environment and select each code service's deployed branch, so that releases use the repository default or my chosen branch. **(Story 9)**

   **Depends on:** Story 8.

   **Acceptance:** UI persists branch selection and independent service configurations; first-release preview/staging creation is unavailable.

10. As a service owner, I want to configure each resource's hardware and lifecycle independently, so that resizing one resource does not resize its siblings. **(Story 10)**

    **Depends on:** Story 9.

    **Acceptance:** UI chooses per-resource CPU/RAM/data/scratch from entitled profiles; app, DB and task hardware remain separate while billing shares one account pool.

11. As a platform operator, I want to load validated versioned plan and profile limits, so that unlimited project counts cannot bypass finite resource entitlement. **(Story 11)**

    **Depends on:** Story 10.

    **Acceptance:** Reject unsupported catalog/configuration, enforce aggregate limits and creation rates, interpret null count caps as unlimited, and expose only runtime-validated hardware.

12. As a service owner, I want to receive durable operation identities and status, so that retries and process restarts converge on one outcome. **(Story 12)**

    **Depends on:** Story 11.

    **Acceptance:** Persist desired/observed state, ownership, operation generation and outbox intent atomically; duplicate deliveries and lost responses do not duplicate effects.

13. As a service owner, I want to store scoped versioned encrypted secrets, so that only authorized consumers can recover them. **(Story 13)**

    **Depends on:** Story 12.

    **Acceptance:** Bind ciphertext to context; use authenticated encryption, separate root-key custody and audited reads; reject copied ciphertext or foreign ownership.

14. As a frontend/backend/job owner, I want to classify and deliver only the secrets each operation needs, so that browser artifacts and unrelated services do not inherit private credentials. **(Story 14)**

    **Depends on:** Story 13.

    **Acceptance:** UI distinguishes public configuration, server/runtime secrets, build secrets and platform credentials; temporary delivery avoids URLs, argv, payloads, labels and ordinary traces.

15. As a service owner, I want to rotate or revoke credentials and recover encryption keys safely, so that compromise does not silently persist across releases or restores. **(Story 15)**

    **Depends on:** Story 14.

    **Acceptance:** Identify consumers, rotate key versions, restart/release where required, verify controlled artifact cleanup, and test backup recovery without resurrecting revoked authority.

16. As a platform operator, I want to replace broad host administration with a versioned restricted node contract, so that public workloads cannot request arbitrary Docker, shell, filesystem or MAAS actions. **(Story 16)**

    **Depends on:** Story 15.

    **Acceptance:** Allow only owned start/inspect/stop/bounded-log/capability/maintenance operations over private authenticated scoped transport; reject runtime/mount/device override attempts.

17. As a platform operator, I want to enroll nodes with single-use bootstrap and revocable identities, so that only verified machines advertise usable capacity. **(Story 17)**

    **Depends on:** Story 16.

    **Acceptance:** Check immutable node ownership, exact runtime capabilities, KVM, storage and network health; revoked, replayed or rogue enrollment fails.

18. As a user, I want to have hardware reserved before a resource starts, so that concurrent workloads cannot overcommit the host or my plan. **(Story 18)**

    **Depends on:** Story 17.

    **Acceptance:** Reserve workload plus VM/host/system/image/storage overhead; account for infrastructure and maintenance; queue or reject boundedly when capacity cannot be reserved.

19. As a service owner, I want to run every build/service/task/hook in its own isolated VM, so that one compromised execution cannot access another. **(Story 19)**

    **Depends on:** Story 18.

    **Acceptance:** Use the approved Kata/containerd/QEMU stack with independent execution credentials; adversarial CPU/memory/PID/FD/disk/log tests stay contained; no public runc fallback.

20. As a project owner, I want to connect services only through explicit private bindings, so that other projects and management networks remain inaccessible. **(Story 20)**

    **Depends on:** Story 19.

    **Acceptance:** UI grants a specific connection; IPv4/IPv6 egress denies host administration, metadata, internal PostgreSQL/Redis, MAAS/BMC and other projects; no arbitrary-code bypass.

21. As an app owner, I want to publish through verified HTTPS domains and safe platform URL handling, so that hosted content cannot impersonate management or reach private targets. **(Story 21)**

    **Depends on:** Story 20.

    **Acceptance:** Verify domain ownership/uniqueness, reserved origins, generated routes, proxy-header trust, safe logs/browser output, and SSRF redirect/DNS-rebinding/alternate-address failures.

22. As a platform operator, I want to fence stale executions and retain uncertain reservations, so that a partition cannot cause duplicate authority or two writers. **(Story 22)**

    **Depends on:** Story 21.

    **Acceptance:** Use execution generations, local expiring leases and stop evidence; lost heartbeat alone never releases capacity; uncertain termination becomes recovery-required and alerts the operator.

23. As an app owner, I want to build my selected commit in a bounded disposable VM, so that repository code cannot execute with host privileges. **(Story 23)**

    **Depends on:** Story 22.

    **Acceptance:** Rootless BuildKit retains process sandboxing, enforces build time/scratch/egress limits, and exports bounded OCI output without host Docker sockets or registry credentials.

24. As an app owner, I want to publish verified immutable images with scoped build credentials, so that secrets do not leak through source fetches, image layers or shared caches. **(Story 24)**

    **Depends on:** Story 23.

    **Acceptance:** Separate repository-fetch from build authority; use secret mounts, inspect real layers/caches, validate archive paths/symlinks, record source provenance and scan images/dependencies.

25. As an app/job owner, I want to use one UI/CLI publish/apply operation with warnings and force acknowledgment, so that I can release without a separate publish approval ceremony. **(Story 25)**

    **Depends on:** Story 24.

    **Acceptance:** Show change/compatibility warnings in one flow; force never bypasses authorization, isolation, allowance checks or existing compatibility holds.

26. As an app/job owner, I want to automatically release pushes to the deployed branch, so that my code updates within my account's allowance. **(Story 26)**

    **Depends on:** Story 25.

    **Acceptance:** Verify source webhooks, coalesce pending work to the newest commit, preserve history, keep active builds unless separately cancelled, and prevent old results replacing newer production.

27. As an app owner, I want to replace production only after readiness succeeds, so that failed releases preserve an intelligible serving version. **(Story 27)**

    **Depends on:** Story 26.

    **Acceptance:** Bound readiness and replacement overlap, record source/image/release identities, preserve prior production before change, and retain compatibility holds if production might have changed, including rollback.

28. As a service owner, I want to start, stop, restart, resize or retire an owned service independently, so that sibling services and retained data remain intact. **(Story 28)**

    **Depends on:** Story 27.

    **Acceptance:** UI shows desired/observed state and partial cleanup/recovery; idempotent retirement checks immutable identities and does not delete unrelated images, data or sibling routes.

29. As a project owner, I want to operate frontend and backend services independently, so that frontend-only, backend-only and combined projects all work. **(Story 29)**

    **Depends on:** Story 28.

    **Acceptance:** UI journeys cover separate source roots, commands, ports, secrets, domains and resources, with correct logs/status and preservation of the other service during changes.

30. As a database owner, I want to provision a dedicated supported PostgreSQL instance and credentials, so that my database is usable without creating an application. **(Story 30)**

    **Depends on:** Story 29.

    **Acceptance:** Pin engine/image; create owned persistent volume, least-privilege consumer and protected admin credentials; private bindings work and public TLS/IP-allowlisted access requires explicit opt-in.

31. As a database owner, I want to receive the selected usable data and RAM limits, so that system/WAL overhead does not consume my advertised allowance. **(Story 31)**

    **Depends on:** Story 30.

    **Acceptance:** At minimum PG prove 0.25 CU/1 GB RAM/1 GB data; enforce relation/index/TOAST accounting and protected reserves; safe growth rejection preserves data and administrative recovery.

32. As a database owner, I want to choose supported PG sizes, idle suspension and bounded autoscaling, so that I control compute usage without changing other resources. **(Story 32)**

    **Depends on:** Story 31.

    **Acceptance:** Respect plan ceilings, fixed-size ladder, autoscaling spread and always-on constraints; fence stop/replace resizing; reconnect clients; wake only idle-suspended eligible databases, never manually/quota-stopped ones.

33. As a database owner, I want to retain verified backups and point-in-time restore history, so that I can recover the promised available window. **(Story 33)**

    **Depends on:** Story 32.

    **Acceptance:** Use encrypted base backups plus continuous WAL archiving, bounded snapshots/history bytes and accurate available-window UI; retain prerequisite base/WAL and report archive/space degradation.

34. As a database owner, I want to restore or upgrade through controlled owned operations, so that recovery and engine changes preserve consistency and key custody. **(Story 34)**

    **Depends on:** Story 33.

    **Acceptance:** Restore to a separately admitted target, validate integrity and timestamps, exercise key rotation and old-writer fencing, require normal CU/resource authorization, and prohibit cross-project restore.

35. As a database owner, I want to retain my database during quota exhaustion and ordinary replacement, so that running out of compute does not destroy data. **(Story 35)**

    **Depends on:** Story 34.

    **Acceptance:** Close compute connections safely, preserve volume/backup identities, keep data after manual stop, and delete only through explicit owner action or a separately published future retention policy.

36. As a task author, I want to register ordinary JavaScript/TypeScript task modules using the NMT SDK, so that I can use my own coding style and libraries. **(Story 36)**

    **Depends on:** Story 35.

    **Acceptance:** First-party SDK internals use Effect; customer implementations need no Effect dependency; named tasks, resources and serialization contracts validate through browser-assisted registration and SDK contract coverage.

    **Approved follow-up, 2026-11-10:** Follow the [developer setup and discovery contract](../jobs-task-setup.md): one exported task module, one configured Jobs service, and one trigger call. Automatically discover tasks recursively under the selected service root's `tasks/` directory, without developer-maintained task lists, manifests, registration files, or additional task configuration. Exclude helper exports, dependencies, generated output, and other services; show duplicate task IDs as release-build errors.

37. As a task author, I want to release immutable task implementations at any time, so that new code is available without mutating accepted runs. **(Story 37)**

    **Depends on:** Story 36.

    **Acceptance:** UI packages and identifies source/version/digest; new unversioned submissions and future schedule occurrences select the newest successful release while existing runs pin their original release.

38. As a task caller, I want to submit a durable authenticated idempotent run, so that timeouts or duplicate requests do not launch unintended work. **(Story 38)**

    **Depends on:** Story 37.

    **Acceptance:** Scope keys and request fingerprints to project/environment; return accepted identity only after durable acceptance; preserve at least 30 days after acceptance and terminal state, and reject conflicting fingerprints.

39. As a task owner, I want to execute accepted runs through recoverable dispatch, so that transport retries do not grant execution authority. **(Story 39)**

    **Depends on:** Story 38.

    **Acceptance:** PostgreSQL is authoritative, outbox and BullMQ delivery reconcile independently, workers claim current generations, stale assignments/results are rejected, and capacity wait is not a failed attempt.

40. As a task author, I want to enable bounded retries only for declared retry-safe work, so that interrupted side effects are not repeated blindly. **(Story 40)**

    **Depends on:** Story 39.

    **Acceptance:** Default retries off; respect maximum attempts, backoff/jitter, original release, holds and deadlines; unsafe interrupted work requires review rather than automatic replay.

41. As a task owner, I want to create minute-resolution schedules, so that future work runs predictably within account limits. **(Story 41)**

    **Depends on:** Story 40.

    **Acceptance:** Persist schedule identity, release selection and run deadlines; cap active schedules, deduplicate occurrences, skip quota-missed occurrences, and resume at the next future occurrence without catch-up bursts.

42. As a task author, I want to save an explicit serializable checkpoint and durably wait, so that long waits do not retain billed execution hardware. **(Story 42)**

    **Depends on:** Story 41.

    **Acceptance:** Terminate and confirm resource release, restart the pinned handler with the checkpoint at resume, reject oversized/invalid progress, and retain no arbitrary JavaScript stack or in-memory sleep assumption.

43. As a task owner, I want to cancel runs and enforce absolute deadlines, so that expired work does not start after a later reset or hold acknowledgment. **(Story 43)**

    **Depends on:** Story 42.

    **Acceptance:** UI covers queued/running/waiting/cancelling states; bounded graceful shutdown and stop/fencing evidence precede release; deadlines continue through capacity waits, quota pauses and compatibility holds.

44. As a platform operator, I want to always complete mandatory cleanup independently of customer code, so that failed tasks cannot strand authority or resources. **(Story 44)**

    **Depends on:** Story 43.

    **Acceptance:** Track cleanup durably through worker/process failure, revoke execution credentials and preserve uncertain reservations until termination is proven, even if customer finalization is ineligible.

45. As a task author, I want to register bounded failure and cancellation hooks, so that my cleanup logic can run without controlling NMT's cleanup. **(Story 45)**

    **Depends on:** Story 44.

    **Acceptance:** Pin separate hook executions to the original release, meter them to the same owner pool, honor quota/compatibility holds and retry bounds, and show their outcomes separately from the original run.

46. As a job owner, I want to hold future older-version attempts when a new job release deploys, so that I review compatibility before queued/retrying/waiting work resumes. **(Story 46)**

    **Depends on:** Story 45.

    **Acceptance:** Create durable holds and owner email on successful relevant release; already-running attempts continue unless separately cancelled; original code pinning is preserved.

47. As a job owner, I want to hold affected task versions when a linked NMT backend/API changes, so that old task code does not silently call an incompatible new server. **(Story 47)**

    **Depends on:** Story 46.

    **Acceptance:** Declare API dependencies, include current dependency versions, and retain fresh holds when production may have changed even if release fails or rolls back.

48. As a job owner, I want to review and explicitly resume a held release for its current dependencies, so that an old acknowledgment cannot approve a newer backend. **(Story 48)**

    **Depends on:** Story 47.

    **Acceptance:** Scope acknowledgment to release/environment/dependency versions; another release creates a fresh hold; force apply, quota purchase and email links cannot silently acknowledge it; external APIs support manual hold/resume.

49. As a task author, I want to use isolated local development and multiple workers/provider replicas, so that the same task contract works from development to distributed execution. **(Story 49)**

    **Depends on:** Story 48.

    **Acceptance:** Keep local data/secrets/credentials separate, preserve durable claim/generation semantics under replicated coordination, and prove workers do not duplicate unsafe attempts.

50. As a task owner, I want to inspect runs, attempts, checkpoints, results and hooks in the UI, so that I can debug and recover work without exposing another project's data. **(Story 50)**

    **Depends on:** Story 49.

    **Acceptance:** Show pinned code/dependency versions, holds, retry eligibility, deadlines, bounded safe logs, terminal/expired results and authorized cancellation/resume actions.

51. As an account owner, I want to see one exact CU-hour ledger for all workloads across projects, so that I understand and control my total compute usage. **(Story 51)**

    **Depends on:** Story 50.

    **Acceptance:** Use max(vCPU, RAM/4 GB) times running time with integer accounting; include idle, build/task/hook and release overlap; stopped resources and released durable waits stop accruing.

52. As an account owner, I want to have allowance reserved and reconciled during concurrent work, so that multiple workers cannot overspend or double charge my pool. **(Story 52)**

    **Depends on:** Story 51.

    **Acceptance:** Coordinate budget/admission and bounded stop headroom, reconcile start/stop/size transitions and uncertain acknowledgments, and attribute usage by project/resource without issuing per-project grants.

53. As an account owner, I want to have all account compute suspended at zero allowance, so that usage cannot continue after the shared budget is exhausted. **(Story 53)**

    **Depends on:** Story 52.

    **Acceptance:** Return usage quota exhausted with upgrade/reset information; stop FE/BE/DB/build compute, cancel active tasks boundedly, retain accepted queues, reject new task submissions unaccepted, and preserve login/billing/stop/delete.

54. As an account owner, I want to resume eligible desired-running resources after allowance is restored, so that a reset or purchase recovers service safely. **(Story 54)**

    **Depends on:** Story 53.

    **Acceptance:** Reconcile dependencies automatically; retain manual stops, retired resources, unsafe-retry requirements, compatibility holds and absolute deadlines; skip missed schedules.

55. As an account owner, I want to have monthly UTC allowance reset and disclosed extension expiry, so that I can predict when compute becomes available. **(Story 55)**

    **Depends on:** Story 54.

    **Acceptance:** No included carry-forward; consume included before purchased; default purchased carry-forward off, configurable for future purchases only, with original purchase terms retained and no usage reset on upgrade.

56. As an account owner, I want to review a versioned INR quote before checkout, so that the amount, period and added CU-hours are clear. **(Story 56)**

    **Depends on:** Story 55.

    **Acceptance:** Use integer paise and exact remaining UTC seconds, 15-minute/boundary expiry, profile eligibility and disclosed extension terms; no paid checkout until merchant approval and real INR price bindings exist.

57. As an account owner, I want to receive entitlements only for verified captured payments, so that checkout races, forged callbacks or duplicate webhooks cannot mint allowance. **(Story 57)**

    **Depends on:** Story 56.

    **Acceptance:** Razorpay Orders use raw signed verification, durable event/grant deduplication and API reconciliation; reject wrong owner/amount/currency/mode and handle late/unknown/refund/dispute outcomes.

58. As an account owner, I want to start or upgrade a paid plan immediately and change future renewal safely, so that payments match the current period and my consent. **(Story 58)**

    **Depends on:** Story 57.

    **Acceptance:** Collect prorated Orders; authorize fixed next-boundary subscriptions/replacements when required; preserve consumed usage, reconcile old/new mandate handoff, downgrade/cancel next period and pause ineligible profiles without shrinking data.

59. As a renewing account owner, I want to receive bounded renewal-only grace for eligible delayed collection, so that provider timing does not duplicate grants or unexpectedly discard paid state. **(Story 59)**

    **Depends on:** Story 58.

    **Acceptance:** Use 48 hours from UTC boundary and the previous tier's limits; provisional allowance shares one ledger; capture confirms it once, while halt/revocation/deadline falls back using recorded consumption without invented debt.

60. As an account owner, I want to manage plan, hardware, usage, extensions and suspension from the UI, so that I can make informed changes without hidden charges. **(Story 60)**

    **Depends on:** Story 59.

    **Acceptance:** Show account allowance/reset/expiry, project/resource breakdowns, finite storage/transfer and active-CU caps, queued capacity, quotation consent, renewal state and recovery actions; unlimited counts do not imply unlimited running capacity.

61. As a service owner, I want to receive reliable release/compatibility/quota/operational notifications, so that important action remains visible even if email fails. **(Story 61)**

    **Depends on:** Story 60.

    **Acceptance:** Use Resend with verified sender, durable outbox and signed inbox; preserve notification identity beyond the 24-hour idempotency window; reconcile unknown outcomes and keep UI holds actionable after bounce.

62. As a workload owner, I want to store and retrieve private bounded artifacts, results and backups, so that sensitive objects are accessible only to their authorized consumers. **(Story 62)**

    **Depends on:** Story 61.

    **Acceptance:** Use separate private R2 artifact/backup buckets and an authenticated header-based gateway, manifests/hashes and bounded uploads; validate S3 operations and multipart failures; keep backup keys outside the store.

63. As a platform operator, I want to retain and garbage-collect only owned immutable registry content, so that active runs and rollback records do not lose pinned images. **(Story 63)**

    **Depends on:** Story 62.

    **Acceptance:** Keep GHCR publication/broker authority in management, send only authorized digest-bound content to nodes, and separate GC credentials from workers; reject foreign images and preserve referenced content.

64. As an account owner, I want to have predictable storage, queue, log, payload and transfer limits, so that one workload's retained data cannot consume unbounded capacity. **(Story 64)**

    **Depends on:** Story 63.

    **Acceptance:** Enforce exact catalog byte/rate/deadline limits and visible expirations; targeted storage/network exhaustion preserves unrelated resources; active-run payload/checkpoint data survives until terminal retention starts.

65. As a platform operator, I want to operate multiple private workload nodes and provider replicas, so that capacity scales without weakening ownership or fencing. **(Story 65)**

    **Depends on:** Story 64.

    **Acceptance:** Test node loss, revoke/drain, stale advertisements and partitions; maintain authenticated private networking and current reservations; adding eligible hardware needs no customer task-code changes.

66. As a platform operator, I want to enable automatic provisioning only for approved pools and budgets, so that workload demand cannot purchase or reclaim arbitrary infrastructure. **(Story 66)**

    **Depends on:** Story 65.

    **Acceptance:** Default off, max four nodes per enabled pool, zero spend until operator policy; separate service reconciliation, capacity allocation and machine provisioning; bounded waiting or explicit rejection otherwise.

67. As a platform operator, I want to provision existing hosts and MAAS machines through durable adapters, so that lost provider responses do not create duplicate machines or leaked credentials. **(Story 67)**

    **Depends on:** Story 66.

    **Acceptance:** Use approved pool/machine identities, API compatibility and private MAAS/BMC controls; reconcile ambiguous allocation/deploy outcomes before retry; bootstrap with scoped short-lived material and enroll before advertising.

68. As a platform operator, I want to drain and retire approved ephemeral nodes safely, so that data and authority do not survive reassignment. **(Story 68)**

    **Depends on:** Story 67.

    **Acceptance:** Prove termination/fencing, preserve or migrate persistent data, revoke identities and verify sanitization; never automatically reclaim control-plane or persistent-database hosts.

69. As an account owner, I want to complete supported service and task operations through the console, so that UI journeys are the primary acceptance contract. **(Story 69)**

    **Depends on:** Story 68.

    **Acceptance:** Provide consistent status/errors/confirmation/warnings for creation, release, resources, connections, jobs, billing, logs and deletion; SDK/CLI contracts support the same domain behavior without being the primary acceptance seam.

70. As an administrator, I want to inspect durable audit and operational health records, so that security events and degraded recovery are actionable. **(Story 70)**

    **Depends on:** Story 69.

    **Acceptance:** Audit identities, secret access, release/command/backup/billing/policy changes; retain security audit 365 days, avoid secret output, and expose runtime, quota, provisioning, backup and notification failure states.

71. As a platform operator, I want to restore control-plane state without resurrecting stale work or credentials, so that disaster recovery preserves current authority. **(Story 71)**

    **Depends on:** Story 70.

    **Acceptance:** Verify PostgreSQL/Redis/outbox/lease recovery, reconcile live resources and payments, fence pre-restore generations, protect root keys and test node quarantine and incident procedures.

72. As a maintainer, I want to complete the active NMT-owned TypeScript server migration to readable Effect-based code, so that the first release follows one maintainable implementation standard. **(Story 72)**

    **Depends on:** Story 71.

    **Acceptance:** Use pinned compatible Effect services/layers/schema, typed errors and scoped cleanup at entry points; pure calculations/browser React remain ordinary TS, customer JS/TS stays unrestricted, and Go stays behind versioned contracts.

73. As a release engineer, I want to run comprehensive browser E2E and real-stack failure suites, so that every story is accepted through visible behavior and supported infrastructure. **(Story 73)**

    **Depends on:** Story 72.

    **Acceptance:** Cover independent service combinations, cross-account denial, release/hold races, quota reset/purchase races, concurrent workers, database recovery, payments and retirement; supporting mocks never count as real-stack evidence.

74. As a platform operator, I want to complete independent security assessment and operational readiness, so that self-service untrusted execution has reviewed controls and recovery. **(Story 74)**

    **Depends on:** Story 73.

    **Acceptance:** Record findings/disposition, patching/abuse/incident/key-recovery runbooks, approved host/profile evidence, sender/merchant/bucket/registry permissions and explicitly authorized live payment checks.

75. As a first customer, I want to onboard and run the complete approved production-only platform, so that the first release delivers the full services/Jobs/provisioning/billing vision. **(Story 75)**

    **Depends on:** Story 74.

    **Acceptance:** Run representative UI journeys with ordinary customer JS/TS on approved hosts; all prior stories and release gates pass before opening WorkOS-authenticated public self-service admission.

### Dependency and ownership rules

- The order is **Story 0 → Story 1 → … → Story 75**. Every numbered story
  depends on the preceding story's accepted evidence, not merely a started PR.
- Human Story 0 is **https://github.com/nmt-solutions/nmt-paas/issues/26**, labelled ready-for-human. It is
  complete after a secure, usable host access handoff verified by the agent.
- Agent Story 1 is **https://github.com/nmt-solutions/nmt-paas/issues/27**, labelled ready-for-agent and natively
  blocked by Story 0. This full spec is natively blocked by Story 1; labels never
  authorize skipping prerequisites.
- Stable story numbers identify the work. If later stories become individual
  issues, copy their acceptance contract and add the previous story as a native
  blocker. Do not silently reorder or run the chain in parallel.
- The human initially provides only sample-host SSH/equivalent access.
  AI agents own inventory, installation of authorized test prerequisites,
  standalone POC helpers, execution, diagnostics, results and owned-fixture
  cleanup. They do not hand the test checklist back to the human.
- Check the actual host identity, effective permissions, existing workloads and
  permitted installation/test scope before mutation. Use secure credential
  delivery; no private SSH keys, passwords or provider secrets in issues/chat.
  Do not reimage the sample host, purchase capacity, perform live financial
  actions or delete unrelated resources from the access handoff alone.
- Story 1's mandatory core host/runtime/build/storage/PG/fencing checks must pass
  before Story 2. A failure or missing privilege for those checks is an explicit
  blocker with evidence. Discover provider access without speculative human
  requests; unavailable real provider checks and larger hardware profiles remain
  precisely tracked activation/acceptance blockers rather than false PASS results.
- Full public self-service admission stays disabled through Story 75. Every
  offered profile and activated real integration needs its real validation before
  launch. Standalone/local fixtures do not replace that evidence.

## Implementation Decisions

### Domain, ownership and persistence

- Preserve project/service/environment distinctions: a project is an ownership,
  configuration, networking and quota container, not a machine or deployed app.
  A project has 0–1 frontend, 0–1 backend, 0–1 database and 0–N job services;
  services are optional. Account-wide project/app counts have no plan cap.
- First release has exactly one production environment per project. Code-backed
  services independently use the repository default or user-selected branch.
  Future previews are separate environments with independent instances/secrets/
  data, no implicit production sharing, and explicit exceptions only.
- Reuse WorkOS identity, PostgreSQL/Drizzle, Redis/BullMQ delivery, GitHub App,
  Traefik and the Go node manager through restricted versioned contracts.
  Browser React remains ordinary TypeScript. NMT-owned TypeScript server,
  first-party SDK and CLI workflows use Effect; customer JS/TS need not.
- Model typed services/configuration, source/build settings, immutable releases,
  image/provenance identities, environment instances, connection/secret bindings,
  desired/observed operations, volume/backup/history records, nodes/reservations,
  task definitions/runs/attempts/checkpoints/schedules/hooks, account plan/usage/
  grant/purchase/payment state, provisioning operations, audit and inbox/outbox.
  Ownership and generation constraints must be enforced transactionally.
- PostgreSQL is authoritative. Persist state transitions with outbox intent;
  transport messages identify durable work rather than authorize it. Deduplicate
  deliveries and reconcile independently after restarts/unknown responses.
- Existing projects are disposable test data. Start fresh on the verified NMT
  target with stale work fenced and cleanup restricted to known NMT resources.
  Legacy project classification/backfills/history compatibility are unnecessary.
  Host-wide container/image/volume/network pruning is not part of initialization.

### Security and execution contracts

- Authorize every actual resource and recheck authority in background work.
  Separate user, administrator, service-client, worker, runtime and provisioner
  identities. Use private authenticated scoped machine transport, preferably
  mutual authentication, short-lived execution credentials and revocable
  enrollment; a user-provided ID is never ownership proof.
- Keep management cookies/origins and infrastructure separate from hosted
  content. Require secure sessions, administrative MFA/step-up, CSRF/origin/CORS
  protection, safe browser output and explicit domain ownership.
- A dedicated secrets module handles authenticated context-bound encryption,
  consumer classification, delivery, key rotation, revocation and recovery.
  Root keys are separate from ordinary database/backup storage. Do not deliver
  all project secrets to builds/frontend bundles. Exclude secret values from
  URLs, argv, payloads, labels, metadata and ordinary diagnostics. Redaction
  cannot stop code deliberately entrusted with a secret from disclosing it.
- Pin Ubuntu 24.04 LTS x86_64 Linux/KVM/cgroup v2, containerd 2.4.2, Kata 4.3.1
  runtime-rs, bundled QEMU 11.0.1, BuildKit 0.34.2, Node 26.13.0 and PostgreSQL
  18.6, with verified binary/image/guest digests recorded by the executing agent.
  Treat these as approved design pins, not claims of a completed integration.
- One independent Kata VM per build, service runtime, task attempt and customer
  hook attempt. Separate credentials/data identities and bounded guest plus host
  resource enforcement. No customer-selected grouping/runtime/host mounts,
  privileged execution, host namespaces/sockets or public runc fallback.
- BuildKit runs inside a disposable VM, rootless with process sandbox retained,
  using a tested snapshotter and bounded OCI export. Source fetch credentials
  are separated from later repository-controlled code. Trusted management
  publishes/imports by digest through a broker; no shared registry PAT is placed
  in a workload or general worker. Partition caches and validate archive paths.
- Reserve workload CPU/RAM, sandbox/host/image/metadata/WAL overhead and retained
  data before execution. Do not infer a fractional quota from VM topology or CPU
  weights alone. No CPU/RAM overcommit; unsupported capabilities fail admission.
- Enforce project-private bindings and IPv4/IPv6 egress outside customer-code
  cooperation. Block management/metadata/internal databases/MAAS/BMC/other
  projects. Protect platform URL fetches from SSRF, redirects, DNS rebinding and
  alternate address forms; allow only explicitly authorized private targets.
- Use durable operation/generation identities and locally enforced expiring
  execution leases. An unreachable worker is not assumed stopped; require
  confirmed termination/fencing before replacement/resource reuse. Otherwise
  mark recovery-required, quarantine capacity and alert the operator.

### Releases, Jobs and compatibility

- One publish/apply flow for UI/CLI, with warnings and explicit force
  acknowledgment. Force cannot bypass authorization, quota, isolation or holds.
  Branch pushes automatically release within account allowance. Coalesce pending
  commits; preserve history and prevent stale completion from replacing newer
  production. Do not kill an active build merely because a newer push arrived.
- Bound readiness and temporary replacement overlap. Failure before production
  may change preserves the previous serving version/compatibility state; once
  production may have changed, retain a fresh compatibility hold through rollback.
- Jobs support only the agreed named task definitions/releases, authenticated
  submit/status/cancel, resources, idempotency, declared retry safety, bounded
  retries, minute schedules, checkpoint waits, deadlines, finalization, logs/
  metrics/notifications/recovery, replicas/workers and isolated local development.
- Run acceptance records an immutable release and request fingerprint scoped to
  project/environment. Existing queued/retrying/waiting runs never migrate to
  new code; new unversioned submissions and future schedule occurrences select
  the newest successful release. Idempotency records persist for at least 30 days
  after acceptance AND 30 days after terminal state, with no active-run expiry.
- Retry defaults off unless explicitly declared safe and bounded. Capacity wait
  is not a failed attempt. Durable wait saves serializable progress, confirms
  termination and releases hardware; resume restarts the original handler with
  that checkpoint. There is no arbitrary JS stack capture or exactly-once promise
  for external side effects.
- A new job release or linked NMT backend/API release holds affected older
  versions' subsequent queued starts, retries and checkpoint resumptions and
  sends an owner review email. Already-running attempts continue unless separately
  cancelled; a hold cannot preserve in-flight API compatibility.
- Acknowledgment binds one job release, environment and current dependency
  versions. A later backend deployment creates a new hold that an older email/
  acknowledgment cannot clear. External API changes use manual hold/resume;
  force apply, automatic releases and quota restoration do not acknowledge them.
- Separate mandatory NMT cleanup from optional bounded customer hooks. Hooks
  keep their original release, use the same owner compute pool, honor applicable
  quota/compatibility holds, and have separately observable outcomes. Cleanup
  and authority revocation never depend on customer hook success.
- Absolute deadlines continue across pauses/holds. At quota exhaustion reject
  new run submissions without acceptance, preserve accepted runs, cancel active
  attempts boundedly and retain retry-safety rules. Skip missed schedule
  occurrences; do not generate a catch-up burst.

### Account metering, hardware and billing

- The billing boundary is the user account, with one plan and one included/
  purchased CU-hour pool across all projects and workload types. Project/resource
  views attribute usage without creating grants. Project/app creation is not a
  billable compute operation; retained storage still counts. Null count caps
  explicitly mean unlimited counts, not zero or an unresolved configuration.
- Each FE/BE/DB/task/hook independently chooses CPU, workload RAM and data/scratch.
  CU weight is max(allocated vCPU, workload RAM / 4,000,000,000 bytes). Meter
  allocated CU times actual running time, including idle running resources,
  builds and release overlap. Stopped compute and released durable waits incur no
  runtime CU. Use integer milliCU-milliseconds: 1 CU-hour = 3,600,000,000 units.
  Product MB/GB are decimal; kernel MiB/GiB provisioning conversion is explicit.
- Initial Free/Starter/Pro grants are 200/2,000/8,000 CU-hours per UTC calendar
  month. No included carry-forward. Included grants are consumed before purchased
  extensions; default extension carry-forward is off, configurable only for
  future purchases while preserving the terms of each existing purchase.
- Exhausted compute allowance stops all account FE/BE/DB compute and pauses/queues
  builds/tasks/hooks, preserving volumes/backups/history/accepted work and
  returning usage quota exhausted with an upgrade/reset action. Login, usage,
  billing and authorized stop/delete remain available. Reset/purchase reconciles
  desired-running resources in dependency order without clearing manual stops,
  deadlines, retired states, unsafe retries or compatibility holds.
- Aggregate storage/network/log/queue limits remain distinct from CU-hours.
  Storage/traffic exhaustion restricts the affected operation/resource safely,
  preserving unrelated resources and retained database data. No automatic
  inactivity/data-deletion policy is introduced in v1.
- India merchant and INR settlement/customer billing use Razorpay Orders plus
  fixed monthly Subscriptions. Current-period starts/upgrades are collected via
  prorated Orders; future fixed renewal starts at the UTC boundary. Restricted
  changes require fresh replacement mandate consent, one intended collector per
  owner/period and reconciliation of uncertain create/cancel results.
- Payment/entitlement ledgers are NMT-owned. Grant a purchase only after verified
  capture with expected amount/currency/owner/mode; raw signed callbacks/events,
  durable event/payment/grant deduplication and provider reconciliation handle
  replay, races, timeouts and late/refunded/disputed payments. Subscription
  authentication is not capture. Keep actual INR rate cards/provider identifiers
  and merchant eligibility explicitly bound before checkout; do not invent prices.
- Quotes expire in 900 seconds or at the UTC boundary; prorate exact remaining
  seconds and use integer paise. Extensions are 100/500/2,000 CU-hours via separate
  Orders. Default automatic-renewal ceiling is INR 14,999 and actual enabled-method
  limits; larger recurring amounts need an explicitly reviewed collection policy.
- Eligible previously verified paid renewals get at most 48 hours of renewal-only
  grace from the UTC boundary at the prior tier's limits. One provisional grant
  shares the consumed-usage ledger; capture confirms it once. Initial purchase,
  upgrade, extension, revoked/cancelled mandate, dispute or plan expansion has no
  grace. Halt/revocation/deadline falls back to eligible entitlement minus recorded
  use, preserving data without fabricating debt or an automatic extra charge.

### PostgreSQL, artifacts and provisioning

- Neon's compute/RAM ladder is the PG hardware reference; PG still uses the
  common NMT account pool, not a separate Neon plan/grant/wallet/invoice. NMT
  allocates 1 vCPU quota and 4 GB workload RAM per PG CU; this explicit allocation
  policy is not a guarantee of identical Neon processors/performance.
- Fixed PG sizes are 0.25, 0.5, whole CU 1–16 and even CU 18–56, filtered by plan.
  Free maximum is 2 CU/8 GB, Starter 16 CU/64 GB, Pro fixed 56 CU/224 GB; global
  autoscaling maximum 16 CU and range spread 8 CU. Larger fixed sizes stay always
  on. Resize initially uses a fenced stop/replace with static guest memory and
  may disconnect clients; never attach one writer volume to two live writers.
- Minimum PG is 0.25 CU/250 millicores/1 GB RAM/1 GB usable data. It replaces the
  old 256-MB PG target; free FE/BE/tasks remain 0.5 vCPU/256 MB RAM/256 MB data.
  PG instance storage, CPU/RAM, history, backup and transfer consume the same
  relevant account limits. A maximum selectable volume is not extra aggregate
  capacity. Publish only profiles backed by real execution evidence.
- Provision a dedicated pinned PG instance, persistent volume and protected admin/
  least-privilege consumer credentials. Private bindings by default; explicit
  outside access requires TLS and an IP allowlist. Reserve system/WAL/recovery/
  metadata beyond usable customer relation/index/TOAST allowance. max_wal_size
  remains a soft checkpoint target; enforce safe reserve alarms/suspension.
- Idle PG stops after 300 seconds on Free (cannot disable), 300 seconds by default
  on paid (may disable); Pro may configure down to 60 seconds where supported.
  The stable endpoint wakes only idle-suspended, otherwise eligible resources;
  manual/quota/admin holds block wake. Minimum-candidate tuning is not Neon's
  cache implementation and requires real query/concurrency testing.
- Use base backups plus continuous WAL archiving for PITR: Free up to six hours
  or 1 GB of changes; Starter up to seven days; Pro up to thirty days; paid default
  one day. Retain the base and prerequisite WAL for the shown window. Snapshots,
  history and base backups share backup-object limits; disclose a shorter
  available window when bytes are exhausted. Manual snapshot ceilings are
  1/100/100. Logical dumps are exports; a live directory copy is not a backup.
- Retain data through ordinary replacement/quota suspension. Never automatically
  start a replacement writer without safe storage/fencing. Restore and engine
  upgrade are durable owned admitted operations; no automatic data shrink.
- Private GHCR uses trusted publisher/broker and separate reference-aware GC.
  Private R2 uses separate artifact/backup buckets, authenticated header-based
  gateway access, bounded manifests/hashes and verified S3 operations; backup
  encryption keys are separate. No assumption of AWS-only versioning/policy/
  Object Lock/KMS capabilities or live PGDATA on object storage.
- Resend uses a verified transactional sender/scoped key, durable outbox and signed
  inbox. Provider idempotency lasts 24 hours; reconcile unknown outcomes beyond
  the window rather than blind resend. UI holds remain actionable after bounce.
- Existing-host and MAAS API 2.0 adapters separate service reconciliation,
  capacity allocation and provisioning. Automatic provisioning defaults off,
  four nodes maximum per enabled pool and INR 0 spend until operator policy.
  Allocation/deployment response loss requires inventory reconciliation before
  retry. Enrollment/preflight precedes capacity advertising.
- Drain/release verifies machine ownership, termination/fencing, persistent data,
  identity revocation and storage sanitization. Initially automate retirement of
  approved ephemeral workers only; never automatically reclaim controllers or
  persistent database hosts.

### Exact initial catalog: 2026-11-07.3

All limits below are selected design values, not measured capacity or current
application enforcement. Names include their units. A null count is represented
as Unlimited; a null PG history-byte cap means no separate per-history byte cap,
while the account backup-object byte cap still applies.

#### FE/BE/task/hook profiles

| Profile     | CPU millicores | RAM bytes  | CU  |
| ----------- | -------------- | ---------- | --- |
| free-256    | 500            | 256000000  | 0.5 |
| small-512   | 500            | 512000000  | 0.5 |
| standard-1g | 1000           | 1000000000 | 1   |
| memory-4g   | 1000           | 4000000000 | 1   |
| balanced-4g | 2000           | 4000000000 | 2   |
| large-8g    | 4000           | 8000000000 | 4   |

Free permits free-256. Starter permits every application profile except large-8g;
Pro permits all six. Application data/scratch options in bytes are Free
256000000; Starter 256000000/1000000000/2000000000; Pro additionally
5000000000/10000000000/20000000000. CU weight depends on CPU/RAM, not volume size.

#### Build profiles

| Profile       | CPU millicores | RAM bytes  | Scratch bytes | CU  | Timeout seconds |
| ------------- | -------------- | ---------- | ------------- | --- | --------------- |
| build-free    | 1000           | 2000000000 | 2000000000    | 1   | 600             |
| build-starter | 2000           | 4000000000 | 10000000000   | 2   | 1200            |
| build-pro     | 4000           | 8000000000 | 20000000000   | 4   | 2700            |

Free/Starter/Pro select build-free/build-starter/build-pro respectively.

#### Shared account and task limits

| Exact catalog parameter          | Free       | Starter      | Pro          |
| -------------------------------- | ---------- | ------------ | ------------ |
| monthlyCuHours                   | 200        | 2000         | 8000         |
| maxProjects                      | Unlimited  | Unlimited    | Unlimited    |
| maxLongLivedInstances            | Unlimited  | Unlimited    | Unlimited    |
| maxJobServices                   | Unlimited  | Unlimited    | Unlimited    |
| maxTaskDefinitionsPerJobService  | 20         | 100          | 500          |
| maxPersistentDataBytes           | 2000000000 | 12000000000  | 200000000000 |
| maxArtifactAndTaskObjectBytes    | 2000000000 | 20000000000  | 100000000000 |
| maxBackupObjectBytes             | 8000000000 | 64000000000  | 512000000000 |
| monthlyPublicEgressBytes         | 5000000000 | 100000000000 | 500000000000 |
| maxActiveCu                      | 4          | 24           | 80           |
| maxConcurrentTasksAndHooks       | 1          | 4            | 16           |
| maxConcurrentBuilds              | 1          | 2            | 4            |
| maxActiveScratchBytes            | 3000000000 | 32000000000  | 128000000000 |
| maxTaskAttemptSeconds            | 900        | 7200         | 86400        |
| maxRunLifetimeSeconds            | 604800     | 2592000      | 7776000      |
| maxQueuedRuns                    | 100        | 1000         | 10000        |
| maxQueuedPayloadBytes            | 32000000   | 1000000000   | 10000000000  |
| maxPayloadBytes                  | 256000     | 1000000      | 4000000      |
| maxResultBytes                   | 1000000    | 4000000      | 16000000     |
| maxCheckpointBytes               | 64000      | 256000       | 1000000      |
| maxWaitsPerRun                   | 100        | 1000         | 10000        |
| maxChildRunsPerParent            | 10         | 100          | 1000         |
| maxSchedules                     | 5          | 50           | 250          |
| maxHookSeconds                   | 30         | 60           | 300          |
| maxHookAttempts                  | 1          | 3            | 3            |
| maxLogBytesPerExecution          | 10000000   | 50000000     | 250000000    |
| maxLogBytesPerSecondPerExecution | 100000     | 250000       | 1000000      |
| maxOciArchiveBytes               | 1000000000 | 4000000000   | 8000000000   |
| maxUnpackedImageBytes            | 2000000000 | 8000000000   | 20000000000  |
| logRetentionDays                 | 7          | 14           | 30           |
| terminalTaskDataRetentionDays    | 7          | 14           | 30           |
| backupIntervalSeconds            | 86400      | 21600        | 3600         |
| backupRetentionDays              | 3          | 8            | 31           |
| maxSteadyLongLivedCu             | 3          | 20           | 72           |
| maxAdditionalRetryAttempts       | 3          | 5            | 10           |
| maxPids                          | 128        | 256          | 512          |
| maxOpenFiles                     | 1024       | 4096         | 8192         |
| maxFanoutDescendantsPerRoot      | 100        | 1000         | 10000        |
| managementRequestsPerMinute      | 120        | 600          | 3000         |
| serviceCreationsPerHour          | 10         | 30           | 120          |
| maxPublicEgressMbpsPerInstance   | 10         | 100          | 500          |

#### Independent PG selections within each account plan

| Exact catalog parameter      | Free       | Starter                                         | Pro                                                                                                   |
| ---------------------------- | ---------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| maxFixedCu                   | 2          | 16                                              | 56                                                                                                    |
| maxAutoscalingCu             | 2          | 16                                              | 16                                                                                                    |
| defaultIdleSuspendSeconds    | 300        | 300                                             | 300                                                                                                   |
| allowDisableIdleSuspend      | No         | Yes                                             | Yes                                                                                                   |
| instanceDataOptionsBytes     | 1000000000 | 1000000000, 2000000000, 5000000000, 10000000000 | 1000000000, 2000000000, 5000000000, 10000000000, 20000000000, 50000000000, 100000000000, 200000000000 |
| maxRestoreHistorySeconds     | 21600      | 604800                                          | 2592000                                                                                               |
| maxRestoreHistoryChangeBytes | 1000000000 | Unlimited                                       | Unlimited                                                                                             |
| maxManualSnapshots           | 1          | 100                                             | 100                                                                                                   |
| minimumIdleSuspendSeconds    | 300        | 300                                             | 60                                                                                                    |

PG data options are exact selected capacities, subject to aggregate persistent
data. PG history with no separate byte cap remains subject to backup-object
capacity. Do not interpret the null history-byte field as an extra allowance.

#### Common execution limits

| Parameter                                             | Value  |
| ----------------------------------------------------- | ------ |
| defaultRunLifetimeSeconds                             | 604800 |
| retryBaseDelaySeconds                                 | 5      |
| retryMaximumDelaySeconds                              | 900    |
| retryJitter                                           | full   |
| minimumScheduleIntervalSeconds                        | 60     |
| taskCancellationGraceSeconds                          | 30     |
| buildCancellationGraceSeconds                         | 30     |
| serviceStopGraceSeconds                               | 30     |
| databaseStopGraceSeconds                              | 60     |
| hardKillConfirmationTimeoutSeconds                    | 30     |
| pendingCapacityDeadlineSeconds                        | 900    |
| maxConcurrentMaintenancePerOwner                      | 1      |
| payloadAndCheckpointRetentionStartsAfterTerminalState | Yes    |
| preserveDataForActiveRuns                             | Yes    |
| idempotencyDaysAfterAcceptanceMinimum                 | 30     |
| idempotencyDaysAfterTerminalMinimum                   | 30     |
| securityAuditRetentionDays                            | 365    |
| uploadSessionTtlSeconds                               | 900    |
| publicDatabaseAccessDefault                           | No     |
| executionLeaseSeconds                                 | 300    |
| heartbeatSeconds                                      | 10     |
| leaseRenewalSeconds                                   | 30     |
| databaseDataAutomaticInactivityDeletion               | No     |
| artifactGatewayCredentialTtlSeconds                   | 600    |
| defaultAdditionalRetryAttempts                        | 0      |
| maxFanoutDepth                                        | 5      |
| maxReplacementOverlapPerOwner                         | 1      |
| releaseReadinessTimeoutSeconds                        | 120    |
| releaseOverlapMaximumSeconds                          | 180    |
| coreDumpBytes                                         | 0      |

#### Physical admission defaults

| Parameter                               | Value       |
| --------------------------------------- | ----------- |
| provisioningEnabled                     | No          |
| maxNodesPerEnabledPool                  | 4           |
| infrastructureSpendLimitInrPaise        | 0           |
| nodePlatformCpuReserveMinimumMillicores | 1000        |
| nodePlatformCpuReservePercent           | 20          |
| nodePlatformMemoryReserveMinimumBytes   | 2147483648  |
| nodePlatformMemoryReservePercent        | 20          |
| nodeDiskReserveMinimumBytes             | 10000000000 |
| nodeDiskReservePercent                  | 15          |
| perSandboxCpuOverheadFloorMillicores    | 250         |
| perSandboxMemoryOverheadFloorBytes      | 1073741824  |
| databaseProtectedStorageFloorBytes      | 2147483648  |
| instanceFilesystemOverheadFloorBytes    | 67108864    |
| measuredOverheadSafetyPercent           | 25          |
| freePoolCpuAndMemoryPercentMaximum      | 50          |
| freePoolPersistentStoragePercentMaximum | 25          |
| nodeImageCacheMaximumBytes              | 20000000000 |
| allowCpuOrMemoryOvercommit              | No          |
| databaseProtectedReserveWarningPercent  | 70          |
| databaseProtectedReserveSuspendPercent  | 85          |

Reserve greater-of floors/percentages for node work and the greater of per-sandbox
floors or measured p99 overhead plus 25%. The image-cache number is a maximum,
not unaccounted free storage. 70%/85% apply to protected PG reserve usage.

#### Minimum PG tuning candidate requiring POC evidence

| Parameter                    | Value      |
| ---------------------------- | ---------- |
| profileCu                    | 0.25       |
| workloadCpuMillicores        | 250        |
| workloadMemoryBytes          | 1000000000 |
| sharedBuffersBytes           | 134217728  |
| workMemBytes                 | 1048576    |
| maintenanceWorkMemBytes      | 33554432   |
| autovacuumWorkMemBytes       | 33554432   |
| autovacuumMaxWorkers         | 1          |
| maxConnections               | 32         |
| superuserReservedConnections | 3          |
| reservedConnections          | 5          |
| customerRoleConnectionLimit  | 24         |
| minWalBytes                  | 83886080   |
| maxWalCheckpointTargetBytes  | 268435456  |
| maxWalIsHardStorageLimit     | No         |
| tempFileLimitBytes           | 67108864   |
| maxParallelWorkersPerGather  | 0          |
| fsync                        | Yes        |
| fullPageWrites               | Yes        |
| synchronousCommit            | Yes        |
| walLevel                     | replica    |
| validated                    | No         |

These connection limits reserve eight total administrative slots and allow
24 customer-role connections; connection count is not simultaneous heavy-query
capacity. Set per-profile larger-instance tuning only after supported-profile
testing, preserving the same advertised workload resource and durability contract.

## Testing Decisions

### Primary seam: UI end-to-end behavior

- The user explicitly selected **UI end-to-end flows as the primary acceptance
  boundary**. Drive the rendered management console through login, project/service
  creation, independent hardware selection, release, DB connections/restore,
  tasks/retries/waits/holds, usage/billing and retirement. Assert customer-visible
  status, errors, retained data and observable resource effects, not private
  function calls or internal module structure.
- Add one browser E2E harness at the existing management-console boundary. Exercise
  actual UI-to-server workflows with an isolated persistent database, controlled
  source/runtime/provider fixtures and clock controls where appropriate. Seed
  synthetic identities/repositories through test-only fixtures at dependency
  boundaries; never install a production authentication bypass or mark a provider
  integration verified because its fixture passed.
- Keep focused API/SDK/Go protocol, transaction/concurrency and deterministic
  policy tests as supporting coverage. Existing import/auth/dispatch/retirement
  workflows, deployment executor fixtures, real HTTP runtime-log/retirement
  tests, process-restart cleanup tests and Go/TypeScript BullMQ contract tests
  provide prior art. They are not an existing browser suite or proof of Kata
  isolation. Prefer these seams over adding a test seam to every new module.
- A good test exercises public behavior, crosses the meaningful boundary,
  reproduces a plausible failure, observes ownership/usage/data/cleanup outcomes,
  uses bounded synthetic resources, and fails for an actual contract violation.
  Do not mirror implementation details or count mocked infrastructure as
  hardware, encryption, payment or security evidence.

### Story 1: exact agent-driven host/software POCs

The execution checklist is **https://github.com/nmt-solutions/nmt-paas/issues/27**, blocked by the initial human
access handoff **https://github.com/nmt-solutions/nmt-paas/issues/26**. Agents run and report all available checks:

- \*\*P00 — Sample-host inventory and authorized test scope.
- \*\*P01 — Real Linux/KVM and pinned bundle.
- \*\*P02 — Per-resource hardware and complete offered-profile matrix.
- \*\*P03 — Resource stress and measured overhead.
- \*\*P04 — Network and administrative separation.
- \*\*P05 — Isolated BuildKit compatibility.
- \*\*P06 — Build/runtime secret separation.
- \*\*P07 — Persistent storage, usable quota and flush behavior.
- \*\*P08 — Minimum PG SQL and tuning.
- \*\*P09 — PG usable storage, WAL and safe exhaustion.
- \*\*P10 — Private R2 protocol and key custody.
- \*\*P11 — PG backup, PITR and restore.
- \*\*P12 — PG lifecycle, endpoint wake and single writer.
- \*\*P13 — Termination, node loss and fencing primitives.
- \*\*P14 — Private GHCR publication and image transport.
- \*\*P15 — WorkOS, GitHub and ingress foundations.
- \*\*P16 — India/INR Razorpay eligibility and billing feasibility.
- \*\*P17 — Resend sender and delivery feasibility.
- \*\*P18 — Existing-host/MAAS provisioning feasibility.
- \*\*P19 — Measured catalog capacity and agent evidence report.

**Mandatory core gate:** P00–P09 and P11–P13 prove actual host identity,
KVM/sandbox isolation, minimum app/task and build profiles, workload limits,
isolation/secret controls, dedicated durable storage, minimum PG SQL/usable data/
WAL handling, real local encrypted base/WAL restore, resize/stop and fencing.
Local source/registry/archive fixtures may supply dependencies for these core
software POCs, explicitly identified as local fixtures.

**Real provider/profile gates:** P10 and P14–P19 use already available authorized
access. Missing provider credentials/approval/DNS, extra machine/controller
authority or larger-host capacity is recorded as BLOCKED/UNTESTED with the exact
missing input and affected acceptance stage. It does not become PASS and does
not make the human perform the POC. Do not activate real GHCR publication,
WorkOS/GitHub source access, R2-backed backup/artifacts, Resend email, paid
Razorpay checkout or MAAS provisioning before their actual checks pass.
The corresponding implementation/activation story remains blocked when it
reaches that unmet prerequisite. All unresolved real checks gate Story 75.
P19's agent-written report and supported/unsupported matrix are always required.

Each result records target/resource IDs, UTC timestamp/agent, exact versions/
digests/configuration, reproducible commands/run artifacts, positive/negative
cases, redacted output, peaks/p99 basis/sample counts, recovery/cleanup and one
of PASS/FAIL/BLOCKED/UNTESTED. Do not fabricate provider eligibility, hardware,
signed operator approval or measurements.

The planning reference is **8 vCPU/32 GiB/100 GB SSD Linux/KVM** for sequential
Free profiles, two small isolated guests and free builds. Agents inspect the
provided host first; they do not require the human to supply that exact size
when smaller measured capacity safely fits core tests. A Docker-capable Ubuntu
runner proves basic SQL only unless it separately proves working KVM.

One paid 16-CU instance fits planning hardware of 24 vCPU/128 GiB; one paid
56-CU instance fits 80 vCPU/384 GiB before other workloads and disk/I/O needs.
Validate larger profiles only where actual capacity exists, and keep untested
entries unavailable. A suitably sized host can test smaller profiles; several
small hosts do not form one larger PG instance. Use isolated VMs on the supplied
host for suitable restart/restore/fencing POCs; do not assume a second physical
machine was provided. Cross-host/actual MAAS proof waits for authorized capacity.
These are capacity calculations, not throughput/SLA promises.

POC helpers are disposable feasibility artifacts, independent of a completed
NMT implementation. An agent can close Story 1 after mandatory core PASS plus
a complete truthful blocker matrix; it cannot waive failed core isolation or
silently mark pending real provider/large-profile evidence ready for production.

### Subsequent story and final-release evidence

- Accept each Story N only after its UI journey and relevant supporting contract/
  failure tests pass. Story N+1 remains blocked until that evidence is accepted.
- Cover cross-account IDs and credential revocation; unsafe secret publication;
  IPv4/IPv6 network/SSRF paths; runtime-option/host-socket attempts; concurrent
  singleton creation; malformed OCI content; image/cache secret canaries; bounded
  CPU/RAM/PID/FD/disk/log exhaustion; and preservation of sibling resources.
- Inject duplicate/out-of-order/lost transport events, crashes between durable
  intent and delivery, stale generations/results, cancelled/expired waits,
  partitioned workers and uncertain termination. Verify no duplicate authority,
  unsafe external-side-effect retry or premature capacity reuse.
- Exercise branch coalescing, stale completions, failure before/after production
  change, rollback, new job/backend releases, old acknowledgment replay and
  external manual holds. Verify pinned code plus fresh dependency review.
- Exercise account allowance aggregation across many projects without count caps,
  exact mixed-profile time accounting, UTC boundaries, resets, simultaneous
  extension/upgrade/payment events, expired purchases, renewal grace and restored
  desired state without clearing independent holds.
- Verify real PG SQL/usable storage/WAL stress, stable endpoint stop/wake,
  resize reconnects and fencing, encrypted base/WAL restore, available-history
  reporting, failed archive/backup space, node loss and explicit data retirement.
- Exercise real provider test environments and signed event replay/reconciliation,
  then human-authorized live merchant checks and operational DNS/permissions before
  public launch. Record independent security assessment and disposition.
- Formatting, lint, TypeScript and meaningful behavior suites apply to changed
  implementation. Use Prettier, root lint/type checks and readable multiline code
  with gaps between functions/logical statements; running a formatter alone is
  not functional acceptance. This spec does not claim those future tests ran.

## Out of Scope

- Partial product launches that omit approved first-release services, Jobs,
  provisioning, account billing, security or the active server Effect migration.
- First-release preview/staging execution, multiple production environments,
  database copy-on-write branches/read replicas, or implicit production
  secret/data sharing.
- Per-project/app-count billing, separate PG plans/grants/wallets/invoices, or
  treating retained storage/network usage as fungible CU credits.
- Trigger.dev feature parity beyond the Jobs features explicitly listed here;
  automatic detection of releases of external APIs.
- Arbitrary JavaScript stack snapshots or exactly-once external side effects;
  automatic unsafe retries; using force apply as a security/quota/hold bypass.
- Direct Firecracker integration, Harbor, Kubernetes, arbitrary new cloud
  provisioners, customer access to Docker/host/MAAS administration, or a public
  shared-kernel fallback if the selected VM boundary fails.
- Legacy test-project preservation/backfill and host-wide unrelated cleanup.
- Unconsented variable debits, unapproved infrastructure spending, inferred INR
  conversion of Neon prices, or auto-deleting customer data on quota exhaustion.
- Claiming Neon's multi-AZ/SLA/certifications, identical CPU performance or all
  its other products from using its PG hardware reference.

## Further Notes

- This specification synthesizes the user's approved full platform vision and
  latest account-wide unlimited-project model. The approved numeric snapshot is
  2026-11-07.3; later catalog changes need explicit versioned review and retesting
  of affected POCs/entitlements, not silent alteration during implementation.
- The existing ADR decisions on independent environments, untrusted admission,
  pinned task compatibility holds, account CU suspension, fresh initialization,
  Kata/containerd/QEMU and Razorpay periods remain authoritative.
- Hardware/provider POCs and all runtime/database/provider security evidence are
  currently **not executed**. The local Windows checkout supplies planning and
  code review, not Linux/KVM/PostgreSQL acceptance.
- The tracker spec is ready-for-agent as required by the to-spec workflow; the
  linked Story 1 blocker (itself blocked by human access Story 0) prevents
  implementation beginning before core feasibility is proven.
  No deployment, live charge, machine provision or destructive cleanup is
  authorized merely by this specification's publication.
