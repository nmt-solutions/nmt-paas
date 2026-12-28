import { managementLimit } from "@/services/management-limit";
import * as Effect from "effect/Effect";
import { NextResponse } from "next/server";
import { auditIdentity } from "@/services/security-audit";
import { cookieOptions } from "@/config/session-cookies";
import {
  ConsoleIdentity,
  needsOperatorVerification,
  readSessionState,
  identityRequest,
} from "@/services/console-session";
import {
  verificationCookie,
  verificationSeconds,
  verifyAdministrator,
} from "@/services/admin-verification";

export function POST(request: Request) {
  const verification = Effect.gen(function* () {
    const session = yield* readSessionState;
    if (session === "unavailable") {
      return new NextResponse("Verification unavailable. Try again.", {
        status: 503,
      });
    }
    if (!session) {
      return new NextResponse("Log in again.", { status: 401 });
    }
    if (!needsOperatorVerification(session.permissions)) {
      return new NextResponse("Operator access required.", { status: 403 });
    }
    const refusal = yield* managementLimit(session.user.id);
    if (refusal) return refusal;
    const input = yield* identityRequest(() => request.json());
    const proof = yield* verifyAdministrator(session, input);
    yield* auditIdentity(session.user.id, "Administrator verified");
    const response = new NextResponse(null, { status: 204 });
    response.cookies.set(verificationCookie, proof, {
      ...cookieOptions,
      sameSite: "strict",
      maxAge: verificationSeconds,
    });
    return response;
  });
  return Effect.runPromise(
    verification.pipe(
      Effect.provide(ConsoleIdentity.layer),
      Effect.match({
        onSuccess: (response) => response,
        onFailure: (error) => {
          if (error._tag === "AuthenticatorRequired") {
            return new NextResponse(
              "Set up an authenticator app in WorkOS, then try again.",
              { status: 412 },
            );
          }
          if (
            error._tag === "SignInFailed" ||
            error._tag === "AuditUnavailable"
          ) {
            return new NextResponse("Verification unavailable. Try again.", {
              status: 503,
            });
          }
          return new NextResponse("Check the code and try again.", {
            status: 403,
          });
        },
      }),
    ),
    { signal: request.signal },
  );
}
