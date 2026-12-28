Actual-host assessment — 2026-11-16, Codex agent. **P08 bounded SQL/sizing PASS; P07/P09 FAIL. Keep open.**

PostgreSQL 18.6 ran inside real Kata on LUKS2/ext4/virtio-fs storage. At 0.25 CU the selected tuning, migration/transactions/index/TOAST/vacuum, authentication negatives, 24 customer connections plus reserved administration and reconnect passed. The bounded pgbench mix completed 4,066 transactions with zero failures; this is not a production SLA.

Page alignment matters: a 1 GB memory request rounded down to 999,997,440 bytes; minimum physical request was corrected to 1,000,001,536. The customer CU weight remains unchanged.

Storage acceptance failed: counted growth stopped at 999,972,864 bytes, and a normal customer successfully created/wrote in `pg_default`, bypassing the selected-tablespace quota. REVOKE CREATE on that tablespace did not establish an all-path quota. Exact app usable storage and wrong-volume authorization also remain unaccepted.

Temp growth over 64 MiB was rejected, while existing records/admin/checkpoint remained usable. Real archive outage drove WAL beyond the 256 MiB soft checkpoint target. A 100 ms WAL-only guard warned near 70% and fenced near 85% of a 2 GiB reserve; fresh-ID recovery preserved the data. This is not complete system/recovery-reserve accounting or retained-slot/arbitrary-write-rate acceptance.

Agent owns an effective all-path data quota plus independent protected reserve and retest. Evidence staged locally: `postgres-sql.json`, `postgres-storage.json`, `postgres-pressure.json`, `post-pressure-recovery.json` under `docs/poc/evidence/2026-11-16-actual-host/`; reproduction scripts and the consolidated report are in the workspace, not committed/pushed. Core #27 remains blocked.
