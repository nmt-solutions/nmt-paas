import { type NextRequest, NextResponse } from "next/server";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { accountPlan } from "@/services/account";
import { auditIdentity } from "@/services/security-audit";
import {
  authenticate,
  cookieOptions,
  cookiePassword,
  identityRequest,
  sessionCookie,
  sessionLifetime,
  SignInFailed,
  workos,
} from "@/services/console-session";

const loginState = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/));

function redirectTo(path: string) {
  return NextResponse.redirect(
    new URL(path, process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI),
  );
}

export async function GET(request: NextRequest) {
  const state = request.nextUrl.searchParams.get("state");
  const code = request.nextUrl.searchParams.get("code");
  const name = Schema.is(loginState)(state)
    ? `__Host-nmt-login-${state}`
    : null;
  const codeVerifier = name && request.cookies.get(name)?.value;
  const callback = Effect.gen(function* () {
    if (!code || !codeVerifier) return yield* new SignInFailed();
    const { sealedSession } = yield* identityRequest(async () =>
      workos().userManagement.authenticateWithCode({
        code,
        codeVerifier,
        session: {
          sealSession: true,
          cookiePassword: await cookiePassword("session"),
        },
      }),
    );
    if (!sealedSession) return yield* new SignInFailed();
    const { user } = yield* authenticate(sealedSession);
    yield* auditIdentity(user.id, "Signed in");
    // Retry persistence in Account without replaying the authorization code.
    const destination = yield* accountPlan(user.id).pipe(
      Effect.match({ onSuccess: () => "/", onFailure: () => "/account" }),
    );
    const response = redirectTo(destination);
    response.cookies.set(sessionCookie, sealedSession, {
      ...cookieOptions,
      maxAge: sessionLifetime,
    });
    return response;
  });
  const response = await Effect.runPromise(
    callback.pipe(
      Effect.match({
        onSuccess: (response) => response,
        onFailure: (error) => {
          if (error._tag === "MfaRequired") return redirectTo("/sign-in/mfa");
          if (codeVerifier) return redirectTo("/sign-in/retry");
          return new NextResponse(
            "Sign-in failed. Return to the console and log in again.",
            { status: 400 },
          );
        },
      }),
    ),
  );
  if (name) {
    response.cookies.set(name, "", { ...cookieOptions, maxAge: 0 });
  }
  return response;
}
