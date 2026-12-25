import * as Effect from "effect/Effect";
import { NextResponse } from "next/server";
import { verificationCookie } from "@/services/admin-verification";
import { auditIdentity } from "@/services/security-audit";
import {
  ConsoleIdentity,
  readConsoleSession,
  cookieOptions,
  sessionCookie,
} from "@/services/console-session";

const logout = Effect.gen(function* () {
  const session = yield* readConsoleSession;
  if (!session) {
    return false;
  }
  const identity = yield* ConsoleIdentity;
  const revoked = yield* Effect.isSuccess(identity.revoke(session.sessionId));

  // Clearing local access does not depend on the audit store being available.
  yield* auditIdentity(
    session.user.id,
    revoked ? "Session revoked" : "Revocation unconfirmed",
  ).pipe(Effect.catch(() => Effect.logWarning("Session audit unavailable.")));
  return revoked;
});

export async function POST() {
  // Finish an explicit revocation even if the browser navigates away.
  const revoked = await Effect.runPromise(
    logout.pipe(Effect.provide(ConsoleIdentity.layer)),
  );
  const response = revoked
    ? NextResponse.redirect(
        new URL("/", process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI),
        303,
      )
    : new NextResponse(
        "Logged out on this device. Check your active sessions in WorkOS.",
        { status: 503 },
      );
  response.cookies.set(sessionCookie, "", { ...cookieOptions, maxAge: 0 });
  response.cookies.set(verificationCookie, "", { ...cookieOptions, maxAge: 0 });
  return response;
}
