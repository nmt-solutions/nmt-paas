PostgreSQL 18.6 is running in a real Kata VM using a dedicated LUKS2/ext4
SSD-backed filesystem through virtio-fs. The candidate tuning settings were read
back from `pg_settings`, including 128 MiB shared_buffers, 1 MiB work_mem,
32 MiB maintenance/autovacuum memory, one autovacuum worker, 32 total connections,
3 superuser + 5 reserved connections, fsync/full_page_writes/synchronous_commit
enabled, and 64 MiB temp_file_limit.

Passed component tests: migration, committed transaction, rollback, index/TOAST,
vacuum, invalid-password denial, superuser/server-file denial, 24 customer
connections with reserved administration still usable, connection exhaustion,
and reconnect. Temporary-file pressure was rejected at the configured limit.

**FAIL: the candidate tablespace quota does not satisfy the contract.**

- Project quota exhaustion occurred at approximately 999,972,864 counted relation
  bytes, short of the promised 1,000,000,000 usable bytes.
- A normal customer role successfully created and wrote a table in `pg_default`
  despite the attempted CREATE-privilege restriction. This bypasses the dedicated
  quota-controlled tablespace and can consume protected capacity.
- Existing rows and the acknowledged durability marker remained readable, and
  administration/checkpoint remained usable after the bounded exhaustion test.

Also observed: requesting 1,000,000,000 memory bytes yielded a page-rounded-down
effective limit of 999,997,440. Subsequent instances must round the enforced
limit upward to a page boundary rather than shrink the advertised entitlement.

The issue remains open. Storage/WAL protection requires an effective enforcement
design and retest; neither a simple filesystem quota nor max_wal_size alone is
being reported as a complete solution.
