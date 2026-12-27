# Production domains

In **Projects**, choose **Domains** on a frontend or backend service. Add the
hostname, open **DNS record** and publish the TXT record shown there. Leave it
in place so you can recheck ownership before the deadline.

Adding a name creates a request. Verification reserves it for one production
service across both new and imported applications. A missing record or failed
DNS lookup stops routing. Correct the record and choose **Verify** again.
Removing a domain withdraws the route and releases the name.

## Operator settings

The original Docker installation optionally sent Cloudflare Tunnel traffic
to Traefik. That connector does not publish production guest services.
For customer apps, use a separate public tunnel to the trusted ingress
with explicit numbered hostnames such as `app1.nmtsolutions.in`. Preserve
the original host. Never forward directly to a guest, the preview listener
or the [workload manager](production-release.md#workload-tunnel). Avoid a
zone wildcard because the console and other NMT products share the zone.

[Domain settings](../apps/web/src/config/domains.json) keep verification and
routing paused by default. Owners can still prepare their records. A key or
connection setting cannot enable verification or traffic.

- Ownership is valid for `proofHours`, currently 24 hours. The console shows
  the deadline in the viewer's local time. Expiry and unfinished rechecks pause
  traffic while keeping the name reserved. A failed TXT check releases it.
- Public workload admission must also be open. HTTPS ingress requires a
  current verified binding and one ready attachment for the same owner,
  project, production environment, service and configured port. Direct TLS
  requires matching SNI and Host. Only listed proxy peers may terminate TLS
  and supply the original HTTPS host.
- For an app with source or release history, supply `productionTarget` as
  the ingress lookup and the exact guest identity from the trusted attachment.
  The execution, generation, release, image and port must match the serving
  version on each check. Saving a port for the next release leaves the
  existing route unchanged. A stopped app, missing lookup or stale attachment
  receives no traffic. Only an attachment without a managed release or
  source can use the fixed port policy.
- **Check HTTPS** needs approved public ingress addresses. It checks the root
  URL of the verified name, pins a validated address and follows no redirects.

## Verification

The browser suite uses private DNS and HTTPS fixtures to exercise the
owner's workflow and observe what reaches a test service. The PostgreSQL
suite checks competing claims, ownership changes and proxy trust. The URL
tests cover address restrictions, redirects and pinning.

Live DNS, certificate issuance, ingress and workload attachment still need
validation on the separate deployment infrastructure before activation.
