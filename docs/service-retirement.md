# Retire a production service

On **Projects**, choose **Retire** beside the service. Check the name and
confirm **Retire service**. For a reversible pause, use **Stop service** in
the app's release settings instead. Retirement is permanent.

**Retiring** means access is closed but cleanup is still unconfirmed.
Use **Retry cleanup** after a lost response or outage. The project keeps the
service slot while cleanup is pending. **Retired services** lists completed
retirements. A new service gets a new identity and cannot inherit the old
routes, credentials or disk.

## Authority and retention

- The authenticated `project.retireService` mutation accepts only the project
  ID, production environment UUID and service UUID. The owner comes from the
  session. The service UUID names one terminal operation, including retries
  after another service takes the same name or kind.
- The first transaction locks the project, account and service. It saves the
  pending work, cancels unissued reservations and queued releases, disables
  grants in both directions and withdraws only matching domain assignments.
  New source, release, publication, start, lease, route and secret access
  checks reject the retired service. No node call precedes this commit.
- Each private secret is matched by scope, UUID and version against independent
  custody. An empty list also needs confirmation because the application
  backup may predate a secret. A mismatch or outage leaves a retryable item.
  The independent revocation survives a stale application restore. Credential
  rotation at an external issuer remains a separate action.
- Cleanup covers each issued build or guest separately, including both
  replacement slots. A fingerprint recorded at issuance binds the owner,
  production scope, request, host enrollment, generation, image or source,
  hardware, volume and original grant. The existing signed stop protocol
  checks the exact command, lease and cleanup evidence. An in-flight stop
  keeps its sequence until confirmation or timeout. A late restart or resize
  cannot create another writer.
- Only a confirmed stop returns the hardware hold. Usage at the original
  rate, the receipt and removal of that pending item commit together.
  Retained disks still count against storage, including a detached replacement
  disk. No image, volume, publication history or sibling service is deleted.
  Retention review and disposal remain separate operations.

## Deployment and recovery

Drain older issued grants with the existing stop and recovery controls before
applying `20261223165337_service_retirement`. Deploy the matching console,
coordinator and routing changes together. An issued row without its original
fingerprint cannot authorize retirement cleanup. Keep its reservation and
reconcile the original evidence before proceeding. Never reconstruct a target
from a display name or from whichever disk is attached now.

Use [execution recovery](execution-recovery.md) for unconfirmed stops.
Check [independent custody](scoped-secrets.md) if secret revocation remains
pending. Restore the correct authority and version before retrying. If the
saved list is empty and custody has a live copy, reconcile that copy under
the recovery policy. A retry cannot revoke an unlisted copy. A pending
service also prevents whole-project retirement from hiding the retry action.

## Approved acceptance boundaries

- Chromium drives the authenticated Projects page, confirmation and retry after
  reload. Check guest responses, saved data and sibling access through the
  disposable adapters. This cannot establish real guest or ingress behavior.
- The owner API and isolated PostgreSQL exercise concurrent retirement,
  stale requests, ownership, reservations and usage. They cannot verify
  presentation or physical capacity.
- The signed node and loopback publication contracts check exact execution,
  image and volume identities, lost replies and incomplete proof. Only the
  separate approved Linux host can establish actual termination and retention.

Run the browser journey from `apps/web` with
`npx playwright test test/console/service-retirement.spec.ts --workers=1`.
It uses isolated adapters with synthetic data. Public execution stays closed.
Live guest, provider, registry, DNS and ingress acceptance remains deferred.
