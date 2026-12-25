import * as Effect from "effect/Effect";
import { NextResponse } from "next/server";
import { verificationCookie } from "@/services/admin-verification";
import { auditIdentity } from "@/services/security-audit";
import {
  consoleSession,
  cookieOptions,
  identityRequest,
  sessionCookie,
  workos,
} from "@/services/console-session";

export async function POST() {
  const session = await consoleSession();
  const revoked =
    session &&
    (await Effect.runPromise(
      identityRequest(() =>
        workos().userManagement.revokeSession({ sessionId: session.sessionId }),
      ).pipe(Effect.isSuccess),
    ));
  // Never keep a local session alive because recording the remote result failed.
  if (session) {
    await Effect.runPromise(
      auditIdentity(
        session.user.id,
        revoked ? "Session revoked" : "Revocation unconfirmed",
      ).pipe(
        Effect.catch(() => Effect.logWarning("Session audit unavailable.")),
      ),
    );
  }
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
