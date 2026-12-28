# Console sessions

## Acceptance boundaries

- The [browser harness](console-status-and-logs.md) checks cookie scope, sign-in,
  loss of access, cross-origin requests and administrator verification against
  the rendered console and disposable resources. This cannot verify hosted
  WorkOS or ingress.
- HTTP requests exercise authorization without the UI, including direct
  mutations and stream closure. The loopback WorkOS adapter supplies session
  state and authentication challenges, including failures. These checks cannot
  establish production provider behavior.

## Sign-in and expiry

The console uses the WorkOS SDK for AuthKit sign-in. Each login has a
separate ten-minute PKCE verifier cookie keyed by the SDK's random state.
The [session settings](../apps/web/src/config/session.json) define the login,
session and verification lifetimes. The application uses the SDK's default
connection. Only the temporary browser fixture points it at a local provider.
The callback consumes that cookie and checks the signed user and active
provider session before granting access or creating an account. The
[account retry](account-plan.md) still works after a database failure.

The console sets Secure, HttpOnly, host-only `__Host-` cookies at path
`/`. Login and session cookies use SameSite=Lax so the browser can
complete the provider redirect. Only display fields and permissions go to
the sidebar. The access and refresh tokens stay in the SDK's sealed session.

On a browser request near or after access-token expiry, the console uses
[WorkOS session renewal](https://workos.com/docs/authkit/sessions) before
the page or API handler runs. The HttpOnly `__Host-nmt-renew` cookie only
schedules the check. The server opens the original seal and validates the
replacement token, user, session, organization and operator permissions.
It forwards the rotated seal to the same request and saves it in the
browser. Concurrent requests can share an in-progress exchange. A mutation
runs once and the console never resubmits it to recover a session.

The provider's expiry and the one-hour limit from the original WorkOS
session still apply. Renewal cannot extend either limit or the five-minute
operator verification. Each request checks the signed identity against the
provider's latest 100 sessions for that user. A missing, revoked, impersonated
or unconfirmed session denies access. A temporary provider failure leaves
the cookie in place so the owner can retry. The console returns HTTP 503
for a failed renewal or unavailable identity check on a project request.
The live log monitor repeats this check every 2.5 seconds alongside deployment
ownership. Each provider operation has a five-second deadline.

**Log out** asks WorkOS to revoke the session and clears the session,
renewal and verification cookies. If the provider cannot confirm revocation the
console reports local logout and directs the user to check WorkOS sessions.

## Management origin

The origin of `NEXT_PUBLIC_WORKOS_REDIRECT_URI` must serve the console
exclusively and use HTTPS outside localhost. Its hostname must be outside
the generated application namespace. The [NMT production settings](production-release.md)
reserve only numbered app labels for workloads under the shared parent.
Keep hosted content
and custom domains off that host, including other ports. Ingress must
preserve the original host and scheme and reject untrusted forwarding
headers. Keep callback queries, cookies and verification bodies out of
ingress logs.

All writes require the exact console Origin. Only the logout form can
submit a non-JSON write. The console rejects cross-origin API fetches and
CORS preflight, and prevents framing. The OAuth callback accepts a browser
navigation with matching state and verifier.

## Administrator verification

An administrator must have both the signed `admin` permission and a signed
`amr` array containing `mfa`. A missing assertion denies administrator
sign-in. Ordinary owners can still use their own account without this role.

The narrower `nodes:manage` permission requires a verified email and the
same signed MFA assertion. It grants access to [assigned nodes](node-enrollment.md)
only. Node changes require the same five-minute verification as admin changes.
Release approval remains a separate GitHub permission.

Initializing a disposable target, retrying cleanup, operating an approved
test runtime or recovering another owner's publication requires a fresh
authenticator code. Without verification the mutation stops with HTTP 428
before any resource change. The console asks WorkOS to challenge the
administrator's enrolled TOTP factor and verifies the response against that
challenge and factor. A sealed SameSite=Strict cookie records the verified
user and session for five minutes. A new session needs a new verification.

## Verification and activation

Run `npm run test:console` and `npm run test:runtime-logs` at the root.
The loopback fixtures supply signed synthetic claims and a disposable
provider. [P15](https://github.com/nmt-solutions/nmt-paas/issues/34)
still needs to verify hosted sign-in, the signed MFA assertion, factor
enrollment and verification, provider rate limits, revocation and ingress.
The [release settings](../apps/web/src/config/activation.json) enable WorkOS
and keep public workloads and the private Docker importer closed. The existing
console redirected to AuthKit with the registered production callback on
December 27, 2026. Repeat the full sign-in and revocation flow on the staged
release before accepting P15.
