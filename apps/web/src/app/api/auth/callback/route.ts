import { type NextRequest, NextResponse } from "next/server";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import { cookieOptions, setSessionCookies } from "@/config/session-cookies";
import { accountPlan } from "@/services/account";
import { emailDigest } from "@/services/login-request";
import { auditIdentity } from "@/services/security-audit";
import {
  authenticate,
  ConsoleIdentity,
  loginState,
  SignInFailed,
} from "@/services/console-session";

const callbackInput = Schema.Struct({
  state: Schema.Tuple([loginState]),
  code: Schema.Tuple([Schema.NonEmptyString]),
});

function redirectTo(path: string) {
  return NextResponse.redirect(
    new URL(path, process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI),
  );
}

export async function GET(request: NextRequest) {
  const state = request.nextUrl.searchParams.get("state");
  const name = Schema.is(loginState)(state)
    ? `__Host-nmt-login-${state}`
    : null;
  const binding = name ? request.cookies.get(name)?.value : undefined;
  const [codeVerifier, expectedEmail, extra] = binding?.split(":") ?? [];
  const callback = Effect.gen(function* () {
    const {
      code: [code],
    } = yield* Schema.decodeUnknownEffect(callbackInput)({
      state: request.nextUrl.searchParams.getAll("state"),
      code: request.nextUrl.searchParams.getAll("code"),
    }).pipe(Effect.mapError(() => new SignInFailed()));
    if (!codeVerifier || extra !== undefined) {
      return yield* new SignInFailed();
    }
    const identity = yield* ConsoleIdentity;
    const sealedSession = yield* identity.exchange(code, codeVerifier);
    const { session, deadline, renewAt } = yield* authenticate(sealedSession);
    const { user, sessionId } = session;
    // An upstream provider can reuse a cached identity even after logout.
    // Only the verified address chosen for this login may open the console.
    if (
      expectedEmail !== undefined &&
      (!user.emailVerified || emailDigest(user.email) !== expectedEmail)
    ) {
      yield* Effect.isSuccess(identity.revoke(sessionId));
      return redirectTo("/sign-in/different-account");
    }
    yield* auditIdentity(user.id, "Signed in");
    // Retry persistence in Account without replaying the authorization code.
    const destination = yield* accountPlan(user.id).pipe(
      Effect.match({ onSuccess: () => "/", onFailure: () => "/account" }),
    );
    const response = redirectTo(destination);
    setSessionCookies(response, {
      renewAt,
      sealedSession,
      maxAge: deadline - DateTime.toEpochSeconds(yield* DateTime.now),
    });
    return response;
  });
  const response = await Effect.runPromise(
    callback.pipe(
      Effect.provide(ConsoleIdentity.layer),
      Effect.match({
        onSuccess: (response) => response,
        onFailure: (error) => {
          if (error._tag === "MfaRequired") {
            return redirectTo("/sign-in/mfa");
          }
          if (codeVerifier) {
            return redirectTo("/sign-in/retry");
          }
          return new NextResponse(
            "Sign-in failed. Return to the console and log in again.",
            { status: 400 },
          );
        },
      }),
    ),
    { signal: request.signal },
  );
  if (name) {
    response.cookies.set(name, "", { ...cookieOptions, maxAge: 0 });
  }
  return response;
}
