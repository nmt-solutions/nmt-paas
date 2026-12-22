import * as Effect from "effect/Effect";
import { NextResponse } from "next/server";
import { verificationCookie } from "@/services/admin-verification";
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
