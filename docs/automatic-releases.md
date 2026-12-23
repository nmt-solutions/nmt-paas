# Automatic releases from the deployed branch

## Approved acceptance boundaries

- Chromium drives the authenticated Source, Hardware and Release dialogs.
  Check queued commits, history after reload, the active build, serving
  commit and the independent loopback app response after a late completion.
  This cannot verify a hosted identity, a real guest or public traffic.
- The GitHub App HTTP endpoint accepts signed disposable deliveries. Check
  raw body authentication, replay, changing branch heads, installations and
  current ownership against the local GitHub adapter. This cannot establish
  live GitHub delivery or credentials.
- The project API, durable reservations and isolated broker and node exercise
  capacity, allowance, concurrent requests, source revocation, manual review
  and compatibility holds. Their evidence cannot approve a real host, registry
  or production replacement.

## What an owner sees

Save **Source** and **Hardware** for a production frontend, backend or job.
When releases are available, a push to the selected branch requests a build.
The default branch follows GitHub's current default. The **Release** dialog
shows the active build and the next queued commit. **Push history** shows
the latest 20 automatic requests, including superseded and expired commits.
The ledger retains earlier requests and the existing build log expiry applies.

An issued build can finish and publish its image after a newer push. Only
the current request can start a new service. The serving commit stays visible
while a later build runs. A push with an occupied app slot builds only.
Replacing that occupant after readiness is Story 27. A job ends at verified
publication without running tasks or resuming held versions. Manual
[owner apply](apply-releases.md) retains its own review and retry identity.

## Management contract

Apply the `20261223134042_automatic_releases` development migration with the
database and web changes. The management-only `GITHUB_APP_WEBHOOK_SECRET`
authenticates the raw body. Keep it separate from OAuth, installation and
broker credentials. The existing [release gates](source-releases.md) and
console origin checks remain in effect. No credentials enable the feature.

- The sessionless `POST /api/github/push` endpoint accepts JSON on the
  management host, without browser cookies, fetch metadata or Origin.
  It bounds the body at 25 MiB and checks the SHA-256 HMAC before decoding.
  A missing or invalid signature returns 401. Other signed events, tags and
  deletions do no work. A 202 response reveals no matching accounts and
  makes no promise of publication. Retry an unavailable delivery with the
  same signed body and delivery ID.
- Each service requires its active owner, current completed installation,
  verified App, repository membership, matching full name and numeric ID,
  exact deployed branch and readable current head. Provider reads occur
  outside database locks. A concurrent change triggers fresh verification
  before another attempt. A manual source save checks the original selection
  and latest push ID again before writing. If either changed during verification,
  the owner can review the new commit and retry. Each production service
  deduplicates delivery IDs, signed body digests and equivalent notifications
  for the current head.
- Under the project, account and service locks, the latest push replaces
  unissued automatic work. An issued build retains its source, grant,
  execution and reservation. The next request is durable in `ResourceStarts`
  as `queued` with no allocation or guest. The original 900-second wait
  deadline includes time behind that build. The coordinator resumes on
  restart and rechecks authority, selection, build inputs, profile, plan
  and allowance before execution. Uncertain reservations remain held.
- The current push ID fences dispatch and promotion. A superseded build
  retains its outcome, including authenticated cleanup, without starting
  an app. The [publication checks](image-publication.md), signed node
  observations and readiness requirements still apply.

## Isolated verification

After building the database and API SDK packages, run
`npx playwright test test/console/automatic-releases.spec.ts test/console/apply-releases.spec.ts test/console/source-releases.spec.ts --workers=1`
from `apps/web`. The fixture uses disposable keys, a local GitHub adapter,
broker, registry and guest observations. The real GitHub App delivery and
revocation checks remain pending under P15. GHCR remains deferred. Hardware,
sandbox, scratch storage and public workload gates remain closed.
