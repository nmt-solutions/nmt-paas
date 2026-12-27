# Owner notifications

## Approved acceptance boundaries for Story 61

- Chromium drives Projects and Account through publication, review, quota
  suspension and recovery. It checks one visible notice per change after
  restart, failed and pending delivery, owner isolation and explicit review.
  The browser cannot establish real mailbox delivery.
- The authenticated console API and disposable PostgreSQL transactions check
  scope, durable identity, competing workers and crash recovery. They cannot
  establish presentation or provider eligibility.
- The loopback email and identity adapters and signed HTTP webhook exercise
  current verified recipients, replay, mismatched delivery, bounce, timeouts
  and reconciliation after the provider window. They cannot authorize a
  production sender, key or public activation.

## Where to check a change

Open **Account** and find **Notifications**. The latest ten changes appear
first. **Older notifications** shows earlier changes. A job publication or
production cutover has one entry. When it affects jobs, the same entry lists
the versions to review. Rolling back creates another entry, even when the
previous release has already served traffic.

**Email off** means sending is disabled in application settings. Notices
remain available here. Messages already sent keep their delivery status.

**Review** opens the affected job in Projects. Use **Release history** to
[review and resume one version](job-compatibility-review.md). Neither the
link nor a mail receipt changes a hold, an acknowledgment or a run deadline.
**Check service** opens the Release dialog after a readiness timeout or
failed rollback. **View allowance** shows the current plan, usage and
recovery options after compute runs out.

## Persistence and recovery

Apply the development migration `20261224213651_owner_notices` with the
matching database package. It imports existing job and linked API review
requests without deleting or rewriting their outboxes. The publication or
routing transaction writes the new owner entry. A grant trigger records
exhaustion once per UTC grant and restoration, after checking unspent
extensions. Historical usage corrections to a previous month do not alert
the current month.

The console and delivery worker both check current ownership, production
environment, service and held versions. The worker resolves the owner's
verified WorkOS mailbox just before claiming a notice. No addresses, raw
callbacks or message bodies are stored. The notice keeps a recipient digest,
request digest, first attempt time, claim ID and provider ID. Keep these
identities and the signed event inbox across restarts.

An interrupted claim expires after a minute. Recovery first applies matching
signed evidence. A lost response permits an identical request under the
same [Resend idempotency key](https://resend.com/docs/dashboard/emails/idempotency-keys)
only within the catalog's 24 hours, with one minute reserved for transport.
A changed request, rotated sending key, rejected retry or elapsed window
requires review. Never delete the
notice or issue a replacement key to retry an uncertain send. Check the
provider's event history for the [notice tag](https://resend.com/docs/dashboard/emails/tags)
and request a signed event replay for that message. Without matching
evidence the entry stays unconfirmed. Accepted mail awaits a delivery
receipt. A bounce takes precedence over delayed delivery or sent events.

## Production sender and signed receipts

The production sender is staged as `notices@notify.nmtsolutions.in`. Resend
verified the DKIM and SPF records and reported the expected delivery and
bounce for its test addresses. On December 27, 2026, a temporary receiver
collected four signed events from the dedicated webhook. The release handler
processed their original bytes against a disposable database. It recorded
both outcomes, rejected modified bodies and deduplicated repeated events.
This verifies signature handling separately from the live console route.

Receiving signed events is independent of starting new sends. Pausing
outgoing mail preserves delivery updates for messages already in flight.
The webhook is registered at
`https://deploy.nmtsolutions.in/api/email/webhook` and paused while the live
console redirects that path to sign-in. Keep outbound notifications disabled
until the approved release can receive events and the worker can resolve
verified WorkOS recipients. During cutover, check that an unsigned JSON POST
without cookies or Origin returns 401 without redirecting. Enable the
dedicated webhook and verify a signed test event before allowing customer
mail. Pause the webhook again if the console rolls back to the old route.

The first release keeps in-app notices and signed receipts active with
outbound mail paused. The release still checks the sender scope and the
worker's sending key fingerprint. Keep the sending key on the worker. It
also needs the WorkOS client ID and API key to resolve verified recipients.
Both the console and the worker check the webhook signing secret. The
paired preview clears the sender settings.

After the live signed test passes, change `enabled` in the
[email settings](../apps/web/src/config/email.json) in a separately
approved release. Until then the recovery worker starts no mail loop.

P17 passed a bounded feasibility check. Production email remains disabled
in the web application's reviewed email configuration. Activation requires
the verified transactional subdomain, its exact sender, a matching
[domain-restricted sending key](https://resend.com/docs/api-reference/api-keys/create-api-key)
with `sending_access`, the key's SHA-256 fingerprint, verified signed
webhooks and explicit operator approval. Only `RESEND_API_KEY` and
`RESEND_WEBHOOK_SECRET` supply email credentials. The endpoint is fixed.

The server receives `email.sent`, `email.delivered`, `email.bounced` and
`email.failed` at `POST /api/email/webhook`. It checks the
[raw signed body](https://resend.com/docs/dashboard/webhooks/verify-webhooks-requests)
and [Svix headers](https://docs.svix.com/receiving/verifying-payloads/how-manual)
before decoding. It matches the sender, sole recipient, notice tag and
known provider ID. A signed callback can arrive before the sending request
returns. In that case the inbox waits for the claim to settle or expire.

## Local verification

Build the Jobs, API SDK, database and Redis packages. Use the
[disposable setup](task-execution.md#disposable-verification) with an
isolated loopback PostgreSQL connection and Redis 7 on PATH. Run from
`apps/web` with no external credentials.

```sh
node tests/run-auth-workflows.mjs tests/notice-delivery.test.ts
node tests/run-auth-workflows.mjs tests/owner-notices.test.ts tests/job-compatibility.test.ts tests/linked-api.test.ts
node tests/run-auth-workflows.mjs tests/task-submission.test.ts
npx playwright test test/console/job-compatibility.spec.ts test/console/linked-api.spec.ts test/console/production-replacement.spec.ts test/console/compute-suspension.spec.ts --workers=1 --output=.next/owner-notifications
```
