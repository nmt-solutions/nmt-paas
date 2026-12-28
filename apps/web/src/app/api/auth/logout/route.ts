import * as Effect from "effect/Effect";
import { type NextRequest, NextResponse } from "next/server";
import { verificationCookie } from "@/services/admin-verification";
import * as Schema from "effect/Schema";
import { auditIdentity } from "@/services/security-audit";
import {
  beginLogin,
  readChoice,
  type AccountChoice,
} from "@/services/login-request";
import {
  ConsoleIdentity,
  loginState,
  readConsoleSession,
} from "@/services/console-session";
import {
  cookieOptions,
  renewalCookie,
  sessionCookie,
} from "@/config/session-cookies";

function clearSession(request: NextRequest, response: NextResponse) {
  // A callback from a previous tab must not restore the account being left.
  const prefix = "__Host-nmt-login-";
  for (const { name } of request.cookies.getAll()) {
    if (
      name.startsWith(prefix) &&
      Schema.is(loginState)(name.slice(prefix.length))
    ) {
      response.cookies.set(name, "", { ...cookieOptions, maxAge: 0 });
    }
  }
  response.cookies.set(sessionCookie, "", { ...cookieOptions, maxAge: 0 });
  response.cookies.set(renewalCookie, "", { ...cookieOptions, maxAge: 0 });
  response.cookies.set(verificationCookie, "", { ...cookieOptions, maxAge: 0 });
  return response;
}

const logout = Effect.fn("logout")(function* (request: NextRequest) {
  const origin = process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI;
  const redirect = (path: string) =>
    NextResponse.redirect(new URL(path, origin), 303);
  let choice: AccountChoice | undefined;
  if (request.nextUrl.searchParams.get("switch") === "1") {
    const parsed = yield* readChoice(request);
    if (parsed._tag === "None") return redirect("/sign-in/switch");
    choice = parsed.value;
  }
  const session = yield* readConsoleSession;
  if (choice && session?.user.email.trim().toLowerCase() === choice.email) {
    return redirect("/sign-in/different-email");
  }
  // Prepare the new login before ending the current session. A cancelled or
  // invalid choice must leave the current account available.
  const next = choice ? yield* beginLogin(choice) : redirect("/");
  if (session) {
    const identity = yield* ConsoleIdentity;
    const revoked = yield* Effect.isSuccess(identity.revoke(session.sessionId));
    yield* auditIdentity(
      session.user.id,
      revoked ? "Session revoked" : "Revocation unconfirmed",
    ).pipe(Effect.catch(() => Effect.logWarning("Session audit unavailable.")));
    if (revoked) return clearSession(request, next);
    if (choice) return clearSession(request, redirect("/sign-in/signed-out"));
  } else if (choice) {
    // An administrator denied by the MFA gate has no local session to revoke.
    return clearSession(request, next);
  }
  return clearSession(
    request,
    new NextResponse(
      "Logged out on this device. Check your active sessions in WorkOS.",
      { status: 503 },
    ),
  );
});

export function POST(request: NextRequest) {
  // Finish an explicit revocation even if the browser navigates away.
  return Effect.runPromise(
    logout(request).pipe(
      Effect.provide(ConsoleIdentity.layer),
      Effect.catch(() =>
        Effect.succeed(
          new NextResponse("Sign-in is unavailable. Try again.", {
            status: 503,
          }),
        ),
      ),
    ),
  );
}
