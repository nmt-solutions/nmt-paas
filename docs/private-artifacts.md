# Private artifacts and task results

## Approved acceptance boundaries for Story 62

- Chromium signs in, uploads a service artifact, reloads and downloads the bytes. The console also exercises scoped denial, expiry, limits, storage failures, recovery and a task result. Loopback cannot establish hosted identity or bucket privacy.
- The authenticated HTTP, signed guest and PostgreSQL contracts cover concurrent claims, current ownership and leases, retention and byte reservations. These checks cannot establish VM isolation.
- An independent loopback S3 verifier exercises the signed application requests, integrity, lost completion replies, abort and cleanup. The existing encrypted backup and restore suites cover external key custody. These fixtures cannot approve a deployed storage path.

## Owner access

In **Projects**, choose **Artifacts** on a production code service. Choose a nonempty file up to 8 MiB and select **Upload**. The file limit bounds each buffered request below the console proxy limit. The shared plan limit also applies. A file is **Ready** only after a full readback matches the original length and SHA-256. **Download** checks those bytes again. Expand **SHA-256** to compare the digest. **Older files** pages through earlier entries.

**Upload failed** means the request was rejected before publication. If verification was interrupted, use **Check** on the original file. An uncertain write holds its bytes. A process crash can leave **Uploading** until the session expires and the file can be checked. A missing object alone cannot disprove a delayed commit. Before clearing an unresolved hold, fence that writer and reconcile the exact object and any outstanding multipart upload. Retirement withdraws access and retains the object and its charge.

The same-origin service endpoint takes a console session and a JSON command. A transfer also requires a single-use bearer header. Only the verifier is stored. The gateway rejects query parameters, caller-selected ranges, changed lengths and hashes, another service or owner, retired resources and expired or replayed grants. A 600-second write credential cannot extend the original 900-second upload window. File names never select object paths. The storage ledger counts reservations, uncertain uploads and retained objects with task data and published images. Verified outbound bytes are recorded before disclosure under the owner's current UTC month and transfer allowance. An interrupted client download can therefore still count.

## Execution and recovery

The [task broker](task-execution.md) accepts one result on the existing private signed channel. With storage enabled it reserves bytes and checks the pinned task, execution, heartbeat, lease, credential, plan and budget before upload and again at commit. Only the immutable result receipt links a guest object to a run. The owner opens **Result** after confirmed cleanup. Each read checks the released generation, current owner and retention both before and after storage access. Expiry withdraws access immediately. Cleanup retries private deletion and keeps bytes charged until absence is verified. Checkpoints keep their existing retention and pins. Existing inline results remain readable under their original checks. There is no inline fallback after an enabled storage operation fails.

Database owners use [Backups](postgresql-backups.md) and [Restore](postgresql-restore.md). Only the separately approved broker reads physical archives and WAL under the original volume and execution identity. Keep every versioned recovery root outside both buckets and ordinary backups. No gateway grant permits an archive read or a key export.

## Deployment boundary

Apply `20261224221922_private_artifacts` with the matching database package before deploying the console and workers. Disable public domains and anonymous access on each bucket. Keep `ARTIFACT_ENDPOINT`, `ARTIFACT_ACCESS_KEY` and `ARTIFACT_SECRET` in trusted management only. Supply the backup broker's separate credentials and recovery roots as described in the backup guide. Never send storage credentials to guests or browsers.

On December 27, 2026, P10 passed against the two private production buckets. The management client and a temporary unprivileged Linux service both exercised the application adapters. Each wrote and read a 1,024-byte object, rejected a conditional overwrite, uploaded and verified a 5,242,897-byte multipart object and restored an 8,192-byte encrypted test archive. Both buckets rejected anonymous access and returned 403 for the other bucket's key. The clients removed their test objects and verified absence.

Production Vercel and the task worker receive only the artifact connection. The paired preview export disables production artifacts. The separate archive connection and recovery key stay with the backup broker. Repeat the tests after changing buckets or rotating credentials. Customer PostgreSQL restore and workload admission have separate checks.

The adapter follows [R2 S3 compatibility](https://developers.cloudflare.com/r2/api/s3/api/) and [multipart limits](https://developers.cloudflare.com/r2/objects/upload-objects/). It signs requests in headers, uses 5 MiB parts except for the final part and checks [completion responses](https://docs.aws.amazon.com/AmazonS3/latest/API/API_CompleteMultipartUpload.html) for embedded errors. It uses exact-key inventory for cleanup and never authorizes access from a listing.

## Disposable checks

Use the isolated [task execution setup](task-execution.md#disposable-verification) with PostgreSQL 17, Redis 7 and Chrome or Chromium. Build the current workspaces from the repository root. The final two browser checks also require the [PostgreSQL 18.6 tools](postgresql-backups.md#disposable-verification). Use one Playwright worker.

```sh
npm run build --workspace @nmt/jobs --workspace @repo/api-sdk --workspace @repo/database --workspace @repo/redis --workspace @repo/queues
cd apps/web
node --import ./tests/server-only.mjs --import tsx --test tests/artifact-objects.test.ts tests/postgres-backups.test.ts tests/postgres-history.test.ts tests/catalog.test.ts
node tests/run-auth-workflows.mjs tests/artifacts.test.ts
node tests/run-auth-workflows.mjs tests/task-execution.test.ts
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
node tests/run-auth-workflows.mjs tests/task-schedules.test.ts
npx playwright test test/console/artifacts.spec.ts test/console/task-execution.spec.ts --workers=1
npx playwright test test/postgres/backups.spec.ts test/postgres/restore.spec.ts --workers=1
```

Use only a fresh disposable loopback database in `AUTH_TEST_DATABASE_URL`. The suites provision their own temporary credentials. Leave traces, video and screenshots off for private transfers.
