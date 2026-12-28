P15 follow-up, **2026-11-17**: **signed repository-push primitive PASS** using the same saved GitHub PAT. **P15 remains BLOCKED** for the distinct App/inbox/domain acceptance gates.

The PAT has repository-admin/hook access. The agent created one uniquely identified temporary hook and used GitHub's push-test API against the repository's existing latest push. No commit, branch or deployment was created.

- Real SHA-256-HMAC-verified ping and push arrived over the temporary HTTPS callback. Push identified `refs/heads/main` at `e9a996db722158e1eabb81987f0821aaa46f871a`, matching the pinned source archive proof.
- GitHub recorded delivery HTTP200. Actual provider redelivery202 reached the receiver and was deduplicated.
- Body tampering, wrong and missing signatures were denied403. Replaying a valid body with a changed delivery UUID still did not reprocess it; the body digest is also deduplicated.
- Temporary hook deleted204 and GET404 verified; tunnel/receiver stopped. Shared PAT still reads the repository200. No additional PAT or human webhook-secret entry was requested.

Evidence: `docs/poc/evidence/2026-11-16-actual-host/github-webhook-access.json` and `github-webhook-provider.json` (**14 cases**). Raw payloads and the generated secret remain private. Scripts are staged under `scripts/poc/actual-host/`; artifacts are not yet committed. This is a PAT-managed repository hook, not App JWT/installation-token authentication or the actual App hook lifecycle.

The saved Cloudflare token was reused for the domain prerequisite. It lists the exact `nmtsolutions.in` zone and account tunnels200, but DNS record GET returns **403**. The owned-domain POC stopped before creating any DNS record, tunnel or origin. Evidence: `ingress-zone-access.json` and `ingress-domain-provider.json`. The user has been asked to enable Zone DNS Edit for this zone and ensure Account Cloudflare Tunnel Edit on the **same token**; no replacement value is needed. No Workers API permission is required.

Remaining P15 gates: actual App authentication/installation lifecycle (a PAT cannot sign an App JWT), real inbox/hosted WorkOS UI, and owned-domain HTTPS/auth-origin acceptance. P17's separately published Resend PASS is retained. Razorpay's Key ID form expired without submission; no billing call or live payment was executed. GHCR stays user-deferred. #34 and #27 remain open; core P02/P03/P05/P07/P09 are unchanged.
