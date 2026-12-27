# Frontend and backend services

## Approved acceptance boundaries

- Drive Projects in Chromium with a disposable owner and database. Create
  frontend-only, backend-only and combined projects. Reopen each service to
  check saved settings, status and logs. The UI can show a saved choice
  without proving which process serves traffic.
- Read each service's HTTP response through the isolated production target
  adapter. Check the published bytes and signed guest identity during edits,
  replacement and stop. This cannot prove real Linux isolation, DNS or ingress.
- Use the isolated HTTPS fixture with a verified test claim to check that
  only the serving guest and port receive traffic. This covers attachment
  selection and revocation, not public DNS or certificate issuance.
- Exercise the authenticated project API with invalid ports, changed
  selections and foreign or retired identities. Check the visible outcome
  through a fresh read. API checks alone cannot verify presentation.

Use synthetic sources and credentials only. Keep recording off during
secret entry. Real acceptance depends on #63 and its prerequisites.

## Operate one app

In **New project**, select **Frontend**, **Backend** or both. In **Projects**,
open **Source** on the app you want to deploy. Choose the repository,
branch, root, commands and the port the app listens on. Two apps can use
different directories in the same repository. Configure each app's
**Hardware**, **Secrets** and **Domains** separately. A saved domain still
needs ownership verification and an approved route.

**Release** shows the serving commit and port above the saved selection.
Saving source changes leaves the serving version in place. Use **Build and
replace** to switch after readiness succeeds. **Start service** and
**Restart service** reuse the original image, port and volume. A stop
applies to one app. Both apps, their builds and any overlap still draw on
the same account allowance and physical capacity.

**Service log** shows up to ten recent guest requests with the request time,
commit, port and latest observed outcome. **Build log** follows the latest
build even if another version serves. Both respect the request's plan
retention. The console shows platform events only. It does not collect raw
guest output, read legacy deployment logs or display secret values here.
Each read checks current ownership and the production service identity.

## Verify locally

Build the database and API SDK packages. From `apps/web`, run
`npx playwright test test/console/independent-apps.spec.ts --workers=1`.
The fixture selects different files from one synthetic archive, publishes
them to a disposable adapter and reads the result by service ID. It uses
separate synthetic build secrets with the same name. The Starter case
keeps both apps available while a third 8 GB image hold would exceed the
20 GB node cache. Free profiles exercise successful overlap.

The app port is an unprivileged guest port (1024–65535). Verified
[domain routes](service-domains.md) follow the serving release's port.
Saving a port does not change a private binding, create a host listener
or grant public access. Private network, domain and workload gates still
apply. Repeat guest, attachment and provider checks on approved
infrastructure before activation.
