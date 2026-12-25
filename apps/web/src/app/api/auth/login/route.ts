import * as Effect from "effect/Effect";
import { NextResponse } from "next/server";
import settings from "@/config/session.json";
import { cookieOptions, ConsoleIdentity } from "@/services/console-session";

export function GET(request: Request) {
  return Effect.runPromise(
    ConsoleIdentity.use((identity) => identity.login).pipe(
      Effect.provide(ConsoleIdentity.layer),
      Effect.match({
        onFailure: () =>
          new NextResponse("Sign-in is unavailable. Try again.", {
            status: 503,
          }),
        onSuccess: ({ url, state, codeVerifier }) => {
          const response = NextResponse.redirect(url);
          response.cookies.set(`__Host-nmt-login-${state}`, codeVerifier, {
            ...cookieOptions,
            maxAge: settings.loginSeconds,
          });
          return response;
        },
      }),
    ),
    { signal: request.signal },
  );
}
