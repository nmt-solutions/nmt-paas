# Storage and public transfer

## Acceptance boundaries

- The primary Chromium journey follows a signed-in owner from a service to Account. It checks downloaded bytes, elapsed time, limits after reload, recovery and continued access to unrelated actions. Loopback HTTPS and private object fixtures cannot establish live routing or storage isolation.
- The authenticated gateway and Jobs API exercise current ownership, one-time grants, retained results and refusal before disclosure. They do not verify browser presentation.
- Disposable PostgreSQL and HTTP adapter tests check competing requests, partial delivery, reconnects, changing entitlements and separate private traffic. They cannot establish physical disk enforcement or Linux host readiness.

## Storage

Account shows separate totals against the effective plan, including renewal grace. These meters share the owner lock with changes to the plan. Reaching a storage or transfer limit does not spend compute credits or trigger account-wide compute suspension.

- [Persistent capacity](service-hardware.md) counts the usable bytes selected for each service, including stopped services. A matching disk satisfies one selection. Distinct replacement, restore and detached volumes count until reclaimed, even after retirement. Remounts and repeated receipts for the same volume do not allocate more space. Node admission independently checks physical overhead and protected reserves.
- [Objects](private-artifacts.md) include upload reservations, uncertain writes, [task data](task-data-retention.md), retained logs and published images. Cleanup must confirm removal before releasing stored bytes. A full object allowance stops growth and leaves existing downloads available within the transfer allowance.
- [PostgreSQL backups](postgresql-backups.md) include encrypted base archives and WAL, including uncertain uploads. Acknowledging a delete alone cannot release storage. The broker must verify the absence of every part. Retention, last-good-copy protection and [database safety stops](postgresql-storage.md) still apply.

## Public responses

Apply the public transfers migration before switching all download and ingress writers together. Keep earlier artifact receipts. Each owner's monthly usage adds those receipts to the new counters for the UTC month. Plan changes preserve usage, and a new month starts a new total. A compute extension has no effect on transfer.

The hosted gateway counts customer response bodies, including public calls to a path named `/health`. The artifact gateway counts verified file bytes. Opening a task result or checkpoint counts its UTF-8 payload once per read. Uploads, private bindings, internal restore traffic, bodyless probes and routine management responses add no public transfer. There is no customer download route to private recovery archives or keys. A customer file containing an export follows the normal download rules.

Each service and environment shares one rate ceiling across requests, reconnects and gateway processes. A release checks live authority, the monthly remainder and elapsed time. Waiting holds no transaction. The gateway commits bytes before disclosure and cannot prove receipt after a lost reply. Streams release at most 64 KiB per step. A disconnect can still cost the last committed part. A task value returned in one RPC is paced and charged as one value.

An exhausted month returns HTTP 429 before a new public body request reaches the guest. A known file must fit before delivery starts. If capacity runs out during delivery, the stream closes without inserting an error into customer data. Retry after the UTC month changes or a plan upgrade adds room. Public activation and workload host verification remain separate.
