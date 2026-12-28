P10 — **PASS**, actual Cloudflare R2, assessed 2026-11-16T19:18:38.039496+00:00.

Replacement API Token Value, Access Key ID and Secret Access Key were received through three separate secure forms. Their values remain private outside the repository and command arguments. Tests ran from the Windows management client over verified TLS; no parent credential was supplied to a guest.

| Check                                    | Observed                                                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Supplied `nmt-paas` public settings      | Configuration GETs 200; r2.dev disabled, no custom domains                                                |
| Object put/get/head/list/delete          | PASS; SHA-256 equality, bounded range 206, bad MD5 rejected 400                                           |
| Multipart success/failure/abort          | PASS; incorrect completion rejected, valid payload matched, aborted object absent                         |
| Encrypted synthetic backup               | Two AES-256-GCM versions restored, separate private recovery keys, wrong keys rejected                    |
| Short-lived scoped credentials           | Authorized reads 200; foreign-prefix, backup-prefix and write attempts 403                                |
| Separate private artifact/backup buckets | Two unique disposable buckets private; authorized reads 200; cross-bucket reads denied both ways with 403 |
| Cleanup                                  | Zero owned objects/uploads; both disposable buckets deleted, HEAD 404                                     |

Unsigned S3 requests returned 400 `InvalidArgument` requiring Authorization; public-domain privacy was independently checked through configuration GETs. Existing settings and unrelated contents were untouched. Earlier local-only/pre-replacement reports and two corrected harness-expectation attempts remain historical evidence.

Cloudflare's **Workers R2 Storage Read** is an R2 configuration permission. The supplied Write authority additionally allowed disposable bucket create/delete through S3. Configuration REST calls used GET only; no Worker deployment/execution or Basin access was used. [Official permission definitions](https://developers.cloudflare.com/r2/api/tokens/).

Reproducible sources: `scripts/poc/actual-host/r2_provider_test.py` and `r2_bucket_separation_test.py`; private references are supplied via `--private-directory`. Management dependencies are pinned in `requirements-management.txt`. Sanitized reports are in `docs/poc/evidence/2026-11-16-actual-host/`: `r2-provider.json`, `r2-private-buckets.json`, `r2-replacement-verification.json`. These workspace artifacts are not yet committed.

P10 has no remaining credential blocker. This proves bounded provider feasibility; final production resources, credential broker/custody and PG base/WAL integration still need implementation and release acceptance. #34 remains open for P14/P15/P17, and #27 remains open for failed core gates. No catalog profile or production capability is activated.
