**P17 — PASS**, real Resend provider run completed **2026-11-17**.

One parent API key was received securely and reused throughout. The approved `nmtsolutions.in` sending domain was verified. The agent created one disposable domain-scoped sending key and one owned temporary webhook; no additional human role keys or webhook secret were requested.

Real bounded evidence:

- Synthetic compatibility-review mail delivered to the previously authorized recipient; provider test bounce sent only to Resend's documented test address.
- Four actual signed events: sent/delivered for the compatibility email and sent/bounced for the bounce fixture. Raw-body HMAC and timestamp verified before parsing.
- An actual accepted provider request deliberately lost its client response. Retrying with the same idempotency key returned the original email ID; changing the payload returned 409 `invalid_idempotent_request`.
- Altered body, wrong/missing signatures and stale timestamp denied 401. Valid signed duplicate acknowledged without processing again.
- Domain-scoped sending key denied management access401. Temporary key deleted and subsequent send denied401; shared parent still read the approved domain200.
- Owned webhook deleted and GET404 verified. Temporary HTTPS tunnel and local receiver stopped. Unrelated webhook events/content were not retained.

The run recorded **22 cases**. Evidence is staged in `docs/poc/evidence/2026-11-16-actual-host/resend-provider.json`, `resend-assessment.json`, `resend-access-probe.json` and `resend-tunnel-tool.json`; reproducible scripts are in `scripts/poc/actual-host/`. Artifacts are not yet committed. Keys, raw signed payloads and the authorized recipient remain private.

The disposable callback used a provider-digest-verified official Cloudflare client without an account key, Workers API or DNS mutation. Provider delivery establishes receiving-server acceptance, not inbox placement or human reading. The approved From domain was used; production sending layout, stable callback, durable outbox and compatibility-hold UI are later release acceptance.

Only P17 is checked in #27. #34 remains open for P14/P15, with GHCR explicitly user-deferred. #27 remains open for P02/P03/P05/P07/P09 and aggregate acceptance. Razorpay's genuinely missing test-mode pair is being collected securely; existing WorkOS/GitHub/R2/SSH credentials are retained and reused.
